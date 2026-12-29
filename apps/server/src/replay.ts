import { basicExecutors, Engine, type Executor, type Executors, MemoryEventLog, endOf, type NodeResult, type RunEvent, type RunStatus, type Stamped, type Workspace, type Workspaces } from "@fl0/engine"
import { PORTS, type Flow, type FlowNode } from "@fl0/graph"

// Both paths as lines in the order they happened: `node <id>`, `edge <id> #<traversal>`, `run failed over`, and last `finished <status>`.
export type ReplayReport = { recorded: string[]; replayed: string[]; divergence?: string }

// What a node's recorded run came to; "stopped" is a node the Run was stopped at before it had a result.
// `stops` marks the failure of a node killed by the stop.
type Recorded = (NodeResult | { kind: "timed-out" } | { kind: "stopped" }) & { stops?: boolean }

// One run of a node with the Edges taken from it, which the engine logs right after its result; "run" is the Run taking its failure Edge.
type Step = { nodeId: string; run: number; edges: string[] }

type Folded = { steps: Step[]; results: Map<string, Recorded[]>; trigger?: unknown; limits: RunEvent[]; workspace?: Workspace; status?: RunStatus; reason?: string }

// A run.limits event without its attempts: a recorded failure is a node's last attempt, so attempts would make the replay retry it.
function withoutAttempts({ seq: _seq, at: _at, ...e }: Stamped<Extract<RunEvent, { kind: "run.limits" }>>): RunEvent {
  const nodes = e.nodes && Object.fromEntries(Object.entries(e.nodes).map(([id, { maxAttempts: _max, ...rest }]) => [id, rest]))

  return { ...e, ...(nodes && { nodes }) }
}

// Reduces a Run's events to its steps, and to each node's results in the order it had them.
function fold(events: Stamped[]): Folded {
  const folded: Folded = { steps: [], results: new Map(), limits: [] }
  const runs = new Map<string, number>()
  const retriedUsd = new Map<string, number>()
  const unfinished = new Set<string>()
  let timedOut: string | undefined
  let lastFailure: Recorded | undefined

  const result = (nodeId: string, recorded: Recorded) => {
    runs.set(nodeId, (runs.get(nodeId) ?? 0) + 1)
    folded.steps.push({ nodeId, run: runs.get(nodeId)!, edges: [] })
    folded.results.set(nodeId, [...(folded.results.get(nodeId) ?? []), recorded])
    unfinished.delete(nodeId)
    timedOut = recorded.kind === "timed-out" ? nodeId : undefined
    lastFailure = recorded.kind === "failed" ? recorded : undefined
  }
  // A retried attempt's cost is added to the attempt that ended the node, so the Run's spend replays in full.
  const cost = (nodeId: string, costUsd = 0) => {
    const total = costUsd + (retriedUsd.get(nodeId) ?? 0)
    retriedUsd.delete(nodeId)

    return total
  }

  for (const e of events) {
    if (e.kind === "run.started") folded.trigger = e.trigger
    if (e.kind === "workspace.opened") folded.workspace = e.workspace
    if (e.kind === "run.limits") folded.limits.push(withoutAttempts(e))
    if (e.kind === "node.started" || e.kind === "node.waiting") unfinished.add(e.nodeId)
    if (e.kind === "node.retrying") retriedUsd.set(e.nodeId, cost(e.nodeId, e.costUsd))
    if (e.kind === "node.finished") result(e.nodeId, { kind: "finished", output: e.output, costUsd: cost(e.nodeId, e.costUsd), sessionId: e.sessionId })
    if (e.kind === "node.timed-out") result(e.nodeId, { kind: "timed-out" })
    if (e.kind === "node.failed") {
      // A timeout with no timeout Edge also logs the node's failure, which is the same step.
      if (e.cause === "timeout" && timedOut === e.nodeId) timedOut = undefined
      else result(e.nodeId, { kind: "failed", reason: e.reason, cause: e.cause, costUsd: cost(e.nodeId, e.costUsd) })
    }
    if (e.kind === "run.failed-over") folded.steps.push({ nodeId: "run", run: 1, edges: [] })
    if (e.kind === "edge.taken") folded.steps.at(-1)?.edges.push(`${e.edgeId} #${e.traversal}`)
    if (e.kind === "run.failed-over" || e.kind === "edge.taken") lastFailure = undefined
    if (e.kind === "run.finished") {
      folded.status = e.status
      folded.reason = e.reason
      if (e.status !== "stopped") continue
      // A person's stop kills the node that was running, or leaves a waiting one unanswered: the replay stops there too.
      if (lastFailure) lastFailure.stops = true
      for (const nodeId of unfinished) folded.results.set(nodeId, [...(folded.results.get(nodeId) ?? []), { kind: "stopped" }])
    }
  }

  return folded
}

const pathOf = ({ steps, status }: Folded): string[] => [
  ...steps.flatMap(s => [s.nodeId === "run" ? "run failed over" : `node ${s.nodeId}`, ...s.edges.map(e => `edge ${e}`)]),
  `finished ${status ?? "waiting"}`,
]

// The first way the replayed steps differ from the recorded ones, matched by node and run, so the order two branches interleave in doesn't count.
function divergenceOf(recorded: Folded, replayed: Folded): string | undefined {
  const key = (s: Step) => `${s.nodeId} ${s.run}`
  const edges = (s: Step) => [...s.edges].sort().join(", ") || "none"
  const was = new Map(recorded.steps.map(s => [key(s), s]))

  for (const step of replayed.steps) {
    const before = was.get(key(step))
    if (!before) return step.nodeId === "run" ? "the run takes its failure edge, which the recorded run did not" : `node ${step.nodeId} has no recorded output left (run ${step.run})`
    if (edges(before) !== edges(step)) return `edge taken differs after ${step.nodeId} (run ${step.run}): recorded ${edges(before)}, replayed ${edges(step)}`
  }

  const ran = new Set(replayed.steps.map(key))
  const missing = recorded.steps.find(s => !ran.has(key(s)))
  if (missing) return missing.nodeId === "run" ? "the recorded run took its failure edge, which the replay does not" : `recorded node ${missing.nodeId} never runs (run ${missing.run})`
  if (recorded.status !== replayed.status) return `final status differs: recorded ${recorded.status}, replayed ${replayed.status ?? "waiting"}`

  return undefined
}

export const retriedReason = (runId: string) => `run ${runId} was retried, so its path has two passes; replay compares one`

// A decision made from the Run's data alone costs nothing to make again, so a changed condition shows; a judge keeps its recorded answer.
const decidesAgain = (node: FlowNode): node is FlowNode & { type: "decision" } => node.type === "decision" && node.mode !== "judge"

// Runs a finished Run's recorded results through the Flow in a fresh engine: no node does anything, and nothing is spent.
export async function replayRun(flow: Flow, events: Stamped[]): Promise<ReplayReport> {
  const id = events[0]?.runId ?? "?"
  if (!endOf(events)) throw new Error(`run ${id} has not finished, so it has no path to compare yet`)
  // The replay engine never retries, so a retried Run's two passes would always read as a divergence.
  if (events.some(e => e.kind === "run.retried")) throw new Error(retriedReason(id))
  const recorded = fold(events)
  // A Run that ended before any node ran, as one whose workspace wouldn't open, took no path a Flow could change.
  if (!recorded.steps.length) return { recorded: pathOf(recorded), replayed: pathOf(recorded) }

  const stop = new AbortController()
  const timingOut = new Set<string>()
  const executor: Executor = {
    run: async (node, ctx, signal) => {
      const result = recorded.results.get(node.id)?.shift()
      if (!result) {
        // Nothing after this could be compared, so the replay ends here; the step it leaves is the divergence.
        stop.abort("no recorded output left")

        return { kind: "failed", reason: "no recorded output left" }
      }
      if (result.stops) stop.abort(recorded.reason ?? "aborted")
      if (result.kind === "timed-out") timingOut.add(node.id)

      if (result.kind === "finished" && decidesAgain(node)) return basicExecutors.decision!.run(node, ctx, signal)

      // A waiting node logs no result, as a node the recorded Run was stopped at has none.
      return result.kind === "timed-out" || result.kind === "stopped" ? { kind: "waiting", until: new Date(0) } : result
    },
  }
  const types = Object.keys(PORTS).filter(type => type !== "end")
  const executors = Object.fromEntries(types.map(type => [type, executor])) as Executors
  // The recorded workspace is only named, for a `when` or an End that reads run.branch; it is never opened or closed.
  const workspaces: Workspaces = { open: async () => recorded.workspace ?? { type: "shared", path: "" }, close: async () => ({ removed: false }) }
  // A recorded failure is the node's last attempt, so a retry would use up the result of its next run.
  const once = { ...flow, nodes: flow.nodes.map(node => ("retry" in node ? { ...node, retry: undefined } : node)) }

  const log = new MemoryEventLog()
  const engine = new Engine({ log, executors, workspaces, sleep: async () => {} })
  const runId = engine.start(once, recorded.trigger)
  // The recorded Run's limits, so a budget it was given stops the replay where it stopped the Run.
  for (const limits of recorded.limits) log.append({ ...limits, runId })
  let outcome = await engine.run(runId, stop.signal)
  while (outcome.status === "waiting") {
    const next = engine.waiting(runId).find(w => timingOut.delete(w.nodeId))
    const timed = next && (await engine.timeout(runId, next.nodeId, stop.signal))
    if (!timed) break
    outcome = timed
  }
  // Left waiting where the recorded Run was stopped waiting, so it is stopped the same way, with its other branches done.
  if (outcome.status === "waiting" && recorded.status === "stopped") await engine.stop(runId, recorded.reason ?? "stopped")

  const replayed = fold(log.read(runId))
  const divergence = divergenceOf(recorded, replayed)

  return { recorded: pathOf(recorded), replayed: pathOf(replayed), ...(divergence && { divergence }) }
}

// How often each Edge was taken on a path.
function traversals(path: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const line of path) {
    if (!line.startsWith("edge ")) continue
    const id = line.slice(5, line.lastIndexOf(" #"))
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }

  return counts
}

// The recorded path next to the replayed one, then each Edge's traversal count on both, then the verdict.
export function describeReplay({ recorded, replayed, divergence }: ReplayReport): string[] {
  const rows = Array.from({ length: Math.max(recorded.length, replayed.length) }, (_, i) => [recorded[i] ?? "", replayed[i] ?? ""] as const)
  const width = Math.max("recorded".length, ...recorded.map(line => line.length)) + 2
  // Marked only when the paths diverge: two branches may interleave in another order and still take the same path.
  const first = divergence ? rows.findIndex(([was, now]) => was !== now) : -1
  const [before, after] = [traversals(recorded), traversals(replayed)]
  const ids = [...new Set([...before.keys(), ...after.keys()])]
  const idWidth = Math.max(0, ...ids.map(id => id.length)) + 2

  return [
    `  ${"recorded".padEnd(width)}replayed`,
    ...rows.map(([was, now], i) => `${i === first ? "≠" : " "} ${was.padEnd(width)}${now}`.trimEnd()),
    ...(ids.length ? ["", "Edges taken:"] : []),
    ...ids.map(id => `${before.get(id) === after.get(id) ? " " : "≠"} ${id.padEnd(idWidth)}recorded ${before.get(id) ?? 0}  replayed ${after.get(id) ?? 0}`),
    "",
    divergence ? `diverged: ${divergence}` : "same path",
  ]
}
