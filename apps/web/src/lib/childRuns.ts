import { clockTime } from "./runList.ts"
import type { Flow } from "@fl0/graph"
import { formatDuration } from "./duration.ts"
import { formatRoute } from "./route.ts"
import type { NodeLogEntry, RunEventView } from "./runLog.ts"

// What a subflow Node's child Runs are doing, read from their Events; the parent Run shows it without opening them.

export type ChildStatus = "running" | "succeeded" | "failed" | "stopped"
export type ChildRun = { index: number; total: number; runId: string; status: ChildStatus }

// A subflow logs each child as it starts and as it ends: the latest entry per item is the child.
export function childRunsOf(entries: readonly { kind: string }[]): ChildRun[] {
  const byIndex = new Map<number, ChildRun>()
  for (const e of entries) {
    if (e.kind !== "child") continue
    const { index, total, runId, status } = e as ChildRun & { kind: "child" }
    byIndex.set(index, { index, total, runId, status })
  }

  return [...byIndex.values()].sort((a, b) => a.index - b.index)
}

// Such as "2 of 5 · 2 running · 1 queued"; one child needs no count.
export function childSummary(children: readonly ChildRun[]): string | undefined {
  const total = children[0]?.total ?? 0
  if (total < 2) return undefined
  const running = children.filter(c => c.status === "running").length
  const queued = total - children.length

  return [`${children.length - running} of ${total}`, running && `${running} running`, queued && `${queued} queued`].filter(Boolean).join(" · ")
}

export const firstRunning = (children: readonly ChildRun[]) => children.find(c => c.status === "running")

// stopped: its Run ended while it was still going, which is no failure of its own.
export type StepState = "running" | "waiting" | "finished" | "failed" | "stopped" | "next"

export type Step = {
  nodeId: string
  label: string
  type: string
  state: StepState
  visits: number
  startedAt?: string
  durationMs?: number
  // When it last logged, and its lines, oldest first.
  lastLineAt?: string
  lines: string[]
  // Seconds it may run, for "stops at".
  limitSec?: number
  // Why it failed.
  reason?: string
  // When a step waiting for a usage limit's reset goes on.
  pausedUntil?: string
  // A running Subflow's own child Run to follow, and whether a person is asked somewhere inside it.
  inner?: string
  asks?: boolean
  // Its three newest log entries, each its kind and last line.
  recent: { kind: string; text: string; at: string }[]
}

// Each line a log entry prints; a child entry is a Run of its own, not a line.
function linesOf(entry: NodeLogEntry): string[] {
  const text = entry.kind === "tool" ? `${entry.tool} ${entry.input}` : entry.kind === "child" ? "" : entry.text
  return text.split("\n").map(l => l.trimEnd()).filter(Boolean)
}

const HIDDEN = new Set(["trigger", "end"])

// The Nodes reached so far, in the order they first ran, then the next one if only one can follow; trigger and End left out.
export function childSteps(events: readonly RunEventView[], flow?: Flow): Step[] {
  const nodeOf = (id: string) => flow?.nodes.find(n => n.id === id) as { id: string; type: string; label?: string; timeoutSec?: number } | undefined
  const steps = new Map<string, Step>()
  const retrying = new Set<string>()
  let last: string | undefined
  let ended = false
  for (const e of events) {
    if (e.kind === "run.finished") {
      ended = true
      // A step the Run ended under, by a stop or another branch's End, ended with it: its clock stops and its question closes.
      for (const [sid, step] of steps) {
        if (step.state !== "running" && step.state !== "waiting") continue
        const took = step.startedAt ? Date.parse(e.at) - Date.parse(step.startedAt) : undefined
        steps.set(sid, { ...step, state: "stopped", durationMs: took })
      }
    }
    if (e.kind === "run.retried") ended = false
    const id = e.nodeId
    if (!id) continue
    const node = nodeOf(id)
    if (node && HIDDEN.has(node.type)) continue
    let step = steps.get(id)
    if (e.kind === "node.started") {
      step ??= { nodeId: id, label: node?.label ?? id, type: node?.type ?? "", state: "running", visits: 0, lines: [], recent: [], ...(node?.timeoutSec && { limitSec: node.timeoutSec }) }
      if (!retrying.delete(id)) step.visits++
      steps.set(id, { ...step, state: "running", startedAt: e.at, durationMs: undefined, lastLineAt: undefined, reason: undefined, pausedUntil: undefined, lines: [], recent: [] })
      last = id
      continue
    }
    if (!step) continue
    const took = step.startedAt ? Date.parse(e.at) - Date.parse(step.startedAt) : undefined
    if (e.kind === "node.log") {
      const lines = linesOf((e as Extract<RunEventView, { kind: "node.log" }>).entry)
      const entry = (e as Extract<RunEventView, { kind: "node.log" }>).entry
      if (lines.length) steps.set(id, { ...step, lines: [...step.lines, ...lines].slice(-50), lastLineAt: e.at, recent: [...step.recent, { kind: entry.kind === "output" && entry.stream === "stderr" ? "stderr" : entry.kind, text: lines.at(-1)!, at: e.at }].slice(-3) })
    } else if (e.kind === "node.finished") steps.set(id, { ...step, state: "finished", durationMs: took })
    // The Run goes on by the timeout Edge; without one, node.failed follows.
    else if (e.kind === "node.timed-out") steps.set(id, { ...step, state: "finished", durationMs: took })
    else if (e.kind === "node.failed") steps.set(id, { ...step, state: "failed", durationMs: took, reason: (e as { reason?: string }).reason })
    else if (e.kind === "node.waiting") steps.set(id, { ...step, state: "waiting" })
    else if (e.kind === "node.retrying") {
      retrying.add(id)
      const { until } = e as { until?: string }
      // Said as its newest line, so a step waiting for a usage limit doesn't look busy or stuck.
      const text = until && `Usage limit reached, goes on at ${clockTime(until, Date.parse(e.at))}`
      if (text) steps.set(id, { ...step, lines: [...step.lines, text], lastLineAt: e.at, pausedUntil: until, recent: [...step.recent, { kind: "text", text, at: e.at }].slice(-3) })
    }
  }
  const out = [...steps.values()]
  if (ended || !last || !flow) return out
  const targets = [...new Set(flow.edges.filter(edge => edge.from.node === last).map(edge => edge.to.node))]
  const next = targets.length === 1 ? nodeOf(targets[0]!) : undefined
  if (next && !HIDDEN.has(next.type) && !steps.has(next.id)) out.push({ nodeId: next.id, label: next.label ?? next.id, type: next.type, state: "next", visits: 0, lines: [], recent: [] })

  return out
}

export const failedStep = (steps: readonly Step[]) => steps.find(s => s.state === "failed")

const asking = (s?: Step) => Number(s?.state === "waiting" || s?.asks === true)

// Orders what is going on: a question to a person first, then what has logged, newest line first, then the newest started.
const byNews = (a?: Step, b?: Step) =>
  asking(b) - asking(a)
  || Number(Boolean(b?.lastLineAt)) - Number(Boolean(a?.lastLineAt))
  || (b?.lastLineAt ?? b?.startedAt ?? "").localeCompare(a?.lastLineAt ?? a?.startedAt ?? "")

// The step a panel opens on: the one going on with the most to say, else the one that failed.
export function currentStep(steps: readonly Step[]): Step | undefined {
  const live = steps.filter(s => s.state === "running" || s.state === "waiting")

  return [...live].sort(byNews)[0] ?? failedStep(steps)
}

// A running Subflow step with the child Run to follow, and that child's newest line as its own, so it ranks beside its siblings by what goes on inside it.
export function withInner(step: Step, children: readonly { runId: string; steps: readonly Step[] }[]): Step {
  const [first] = children.map(c => ({ runId: c.runId, at: currentStep(c.steps) })).sort((a, b) => byNews(a.at, b.at))
  if (!first) return step

  return { ...step, inner: first.runId, ...(first.at?.lastLineAt && { lastLineAt: first.at.lastLineAt }), ...(asking(first.at) && { asks: true }) }
}

// path runs from the child's Node down to the Node doing the work, such as ["Fix lint", "Build"].
export type LiveLine = { path: string[]; nodeId: string; line?: string; at?: string; waiting?: true; questionLink?: string }

// What the child is doing now; inner is the live line of a running Subflow step's own child.
export function liveLine(steps: readonly Step[], inner?: LiveLine, childRunId?: string): LiveLine | undefined {
  const step = currentStep(steps)
  if (step?.state === "waiting") return { path: [step.label], nodeId: step.nodeId, waiting: true, ...(childRunId && { questionLink: formatRoute({ page: "runs", runId: childRunId, filter: { node: step.nodeId } }) }) }
  if (!step || step.state !== "running") return undefined
  if (step.type === "subflow" && inner) return { ...inner, path: [step.label, ...inner.path] }
  const line = step.lines.at(-1)

  return { path: [step.label], nodeId: step.nodeId, ...(line && { line, at: step.lastLineAt }) }
}

const QUIET_MS = 30_000
const limitText = (sec: number) => (sec % 60 === 0 && sec < 3600 ? `${sec / 60}m` : formatDuration(sec * 1000))

// A running step with no new output for 30 s says so, and when its time limit stops it.
export function quiet(step: Step, now: number): string | undefined {
  const since = step.lastLineAt ?? step.startedAt
  if (step.state !== "running" || step.pausedUntil || !since) return undefined
  const ms = now - Date.parse(since)
  if (ms < QUIET_MS) return undefined

  return `No output for ${formatDuration(ms)}${step.limitSec ? ` · stops at ${limitText(step.limitSec)}` : ""}`
}

// The child Runs of one of a subflow Node's attempts, counted from 1, or of its latest, from its parent Run's Events.
export function childrenOf(events: readonly RunEventView[], nodeId: string, attempt?: number): ChildRun[] {
  const mine = events.filter(e => e.nodeId === nodeId)
  const starts = mine.flatMap((e, i) => (e.kind === "node.started" ? [i] : []))
  const nth = attempt === undefined ? starts.length - 1 : attempt - 1
  if (starts[nth] === undefined) return []

  return childRunsOf(mine.slice(starts[nth], starts[nth + 1]).flatMap(e => (e.kind === "node.log" ? [(e as Extract<RunEventView, { kind: "node.log" }>).entry] : [])))
}

// What an item of `each` is called on its line: itself when it is text, else the first of its name, title, key, path or id.
export function itemName(trigger: unknown, index: number): string {
  if (typeof trigger === "string" || typeof trigger === "number") return String(trigger)
  if (trigger && typeof trigger === "object") {
    const o = trigger as Record<string, unknown>
    const named = ["name", "title", "key", "path", "id"].map(k => o[k]).find(v => typeof v === "string" || typeof v === "number")
    if (named !== undefined) return String(named)
  }

  return `item ${index + 1}`
}
