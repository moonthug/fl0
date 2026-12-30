import { randomUUID } from "node:crypto"
import { RunChanges, RunLeases, type Db, type RunSummary, type SqliteEventLog } from "@fl0/db"
import { RunState, type NodeLimits, type RunStatus } from "@fl0/engine"
import { RETRY_TYPES, type FlowNode } from "@fl0/graph"
import type { FlowLoader } from "./waiting.ts"
import { endingOf } from "./flow-stats.ts"
import { runOutcome } from "./run-outcome.ts"

export type LimitChange = { budgetUsd?: number; nodes?: Record<string, NodeLimits> }

type SetBy = { by?: string; at?: string }
// set says who set each field; a field it leaves out is the Flow's.
export type NodeLimitsInForce = NodeLimits & SetBy & { flow: NodeLimits; set?: { [K in keyof NodeLimits]?: SetBy } }
export type LimitsInForce = { runId: string; spentUsd: number; budget: { usd: number; flowUsd: number } & SetBy; nodes: Record<string, NodeLimitsInForce> }

// A run named by its id, or by a unique prefix of 8 characters or more, as fl0 runs shows it.
export type Resolved = { kind: "run"; run: RunSummary } | { kind: "unknown" } | { kind: "ambiguous"; matches: string[] }

// What fl0 limit did: applied the change here, posted it for the process driving the Run, or refused it.
export type Limited =
  | { kind: "applied"; runId: string; before: LimitsInForce; after: LimitsInForce; spentUsd: number }
  | { kind: "queued"; runId: string; owner: string }
  | { kind: "refused"; runId: string; reason: string }
  | { kind: "finished"; runId: string; status: RunStatus }
  | Exclude<Resolved, { kind: "run" }>

// A Run as the Runs list shows it, with its reason grouped as the Flow stats group it; no budget when its Flow version can't be found.
export type RunWithSpend = RunSummary & { spentUsd: number; budgetUsd?: number; flowBudgetUsd?: number; ending?: string; outcome?: string }

// The Runs given, every Run when none are, with their spend: two queries and one load per Flow version, rather than a replay of each Run.
export async function runsWithSpend(log: SqliteEventLog, load: FlowLoader, listed?: RunSummary[]): Promise<RunWithSpend[]> {
  const runs = listed ?? log.runs()
  const spending = log.spending(listed?.map(r => r.id))
  // Only ended child Runs have an outcome to show under their parent.
  const ends = log.childEnds(runs.filter(r => r.parent && r.finishedAt).map(r => r.id))
  const flows = new Map<string, Promise<{ budgetUsd?: number; ids: Set<string>; endLabels: Map<string, string> }>>()
  const flowOf = (run: RunSummary) => {
    // Without a hash the loader falls back to the graph recorded for that Run, which can differ Run to Run.
    const key = `${run.flowId}@${run.flowVersion}#${run.flowHash ?? `run:${run.id}`}`
    if (!flows.has(key)) {
      flows.set(key, load(run.flowId, run.flowVersion, run.id, run.flowHash).then(
        f => ({
          budgetUsd: f?.policy.budgetUsd,
          ids: new Set([...(f?.nodes ?? []), ...(f?.edges ?? [])].map(x => x.id)),
          endLabels: new Map((f?.nodes ?? []).filter(n => n.type === "end").map(n => [n.id, n.label])),
        }),
        () => ({ ids: new Set<string>(), endLabels: new Map<string, string>() }),
      ))
    }

    return flows.get(key)!
  }

  return Promise.all(runs.map(async run => {
    const spend = spending.get(run.id)
    const { budgetUsd: flowBudgetUsd, ids, endLabels } = await flowOf(run)
    const budgetUsd = spend?.budgetUsd ?? flowBudgetUsd
    const end = ends.get(run.id)
    const outcome = end && runOutcome(run, end, endLabels)

    return {
      ...run,
      spentUsd: spend?.spentUsd ?? 0,
      ...(budgetUsd !== undefined && { budgetUsd }),
      ...(flowBudgetUsd !== undefined && { flowBudgetUsd }),
      ...(run.reason && { ending: endingOf(run.reason, ids) }),
      ...(outcome && { outcome }),
    }
  }))
}

export function resolveRun(log: SqliteEventLog, ref: string): Resolved {
  const exact = log.run(ref)
  if (exact) return { kind: "run", run: exact }
  if (ref.length < 8) return { kind: "unknown" }
  const matches = log.runs({ runId: ref })
  if (matches.length > 1) return { kind: "ambiguous", matches: matches.map(r => r.id) }

  return matches[0] ? { kind: "run", run: matches[0] } : { kind: "unknown" }
}

// The Run's state on the Flow version it started on, or why it can't be read.
async function stateOf(log: SqliteEventLog, load: FlowLoader, run: RunSummary): Promise<RunState | string> {
  const flow = await load(run.flowId, run.flowVersion, run.id, run.flowHash)

  return flow ? new RunState(flow, run.id, log.read(run.id)) : `${run.flowId} v${run.flowVersion} can't be found`
}

const flowLimits = (node: FlowNode): NodeLimits => ({
  ...(node.type === "agent" && node.budgetUsd !== undefined && { budgetUsd: node.budgetUsd }),
  ...("retry" in node && node.retry?.maxAttempts !== undefined && { maxAttempts: node.retry.maxAttempts }),
})

// Each limit in force, the Flow's value beside it, and the latest run.limits event that set it.
export function limitsInForce(state: RunState): LimitsInForce {
  const changes = state.events.filter(e => e.kind === "run.limits")
  const setBy = (e: { by: string; at: string } | undefined): SetBy => (e ? { by: e.by, at: e.at } : {})
  const nodes: Record<string, NodeLimitsInForce> = {}
  for (const node of state.flow.nodes) {
    const budgetUsd = node.type === "agent" ? state.nodeBudgetUsd(node) : undefined
    const maxAttempts = state.maxAttemptsOf(node)
    if (budgetUsd === undefined && maxAttempts === undefined) continue
    const last = changes.findLast(e => e.nodes?.[node.id])
    const budgetBy = changes.findLast(e => e.nodes?.[node.id]?.budgetUsd !== undefined)
    const attemptsBy = changes.findLast(e => e.nodes?.[node.id]?.maxAttempts !== undefined)
    const set = { ...(budgetBy && { budgetUsd: setBy(budgetBy) }), ...(attemptsBy && { maxAttempts: setBy(attemptsBy) }) }
    nodes[node.id] = { ...(budgetUsd !== undefined && { budgetUsd }), ...(maxAttempts !== undefined && { maxAttempts }), flow: flowLimits(node), ...setBy(last), ...(Object.keys(set).length && { set }) }
  }

  return {
    runId: state.runId,
    spentUsd: state.spentUsd,
    budget: { usd: state.budgetUsd, flowUsd: state.flow.policy.budgetUsd, ...setBy(changes.findLast(e => e.budgetUsd !== undefined)) },
    nodes,
  }
}

const positive = (n: unknown): boolean => typeof n === "number" && Number.isFinite(n) && n > 0

// Why the change can't apply to the Run as it is now, or undefined if it can.
export function limitProblem(state: RunState, change: LimitChange): string | undefined {
  return limitProblemOn(state.flow, state.spentUsd, change)
}

// The same checks against a Flow and what has been spent, so a Run can be refused before it starts.
export function limitProblemOn(flow: RunState["flow"], spentUsd: number, change: LimitChange): string | undefined {
  const nodes = Object.entries(change.nodes ?? {})
  if (change.budgetUsd === undefined && !nodes.length) return "nothing to change: give a budget, a Node budget or attempts"
  if (change.budgetUsd !== undefined) {
    if (!positive(change.budgetUsd)) return `a budget of ${change.budgetUsd} isn't a positive number of dollars`
    if (change.budgetUsd < spentUsd) return `a budget of $${change.budgetUsd} is below the $${spentUsd.toFixed(2)} the Run has spent`
  }
  for (const [id, limits] of nodes) {
    const node = flow.nodes.find(n => n.id === id)
    if (!node) return `${flow.id} v${flow.version} has no Node ${id}`
    if (limits.budgetUsd === undefined && limits.maxAttempts === undefined) return `nothing to change for ${id}`
    if (limits.budgetUsd !== undefined) {
      if (node.type !== "agent") return `${id} is a ${node.type} node: only agent nodes have a budget`
      if (!positive(limits.budgetUsd)) return `a budget of ${limits.budgetUsd} for ${id} isn't a positive number of dollars`
    }
    if (limits.maxAttempts !== undefined) {
      if (!RETRY_TYPES.includes(node.type)) return `${id} is a ${node.type} node, which isn't retried`
      if (!Number.isInteger(limits.maxAttempts) || limits.maxAttempts < 1) return `${limits.maxAttempts} attempts for ${id} isn't a whole number of 1 or more`
    }
  }

  return undefined
}

// A change from a request body, or why it isn't one; the values themselves are checked by limitProblem.
export function limitChangeOf(body: { budgetUsd?: unknown; nodes?: unknown } | undefined): LimitChange | string {
  if (!body) return "send { budgetUsd?, nodes?, by? } as JSON"
  if (body.budgetUsd !== undefined && typeof body.budgetUsd !== "number") return "budgetUsd must be a number"
  if (body.nodes !== undefined) {
    if (typeof body.nodes !== "object" || body.nodes === null || Array.isArray(body.nodes)) return "nodes must map Node ids to { budgetUsd?, maxAttempts? }"
    for (const [id, l] of Object.entries(body.nodes)) {
      if (typeof l !== "object" || l === null) return `nodes.${id} must be { budgetUsd?, maxAttempts? }`
      const { budgetUsd, maxAttempts, ...rest } = l as Record<string, unknown>
      if (Object.keys(rest).length) return `nodes.${id} can only set budgetUsd and maxAttempts`
      if ((budgetUsd !== undefined && typeof budgetUsd !== "number") || (maxAttempts !== undefined && typeof maxAttempts !== "number")) return `nodes.${id} takes numbers`
    }
  }

  return { ...(body.budgetUsd !== undefined && { budgetUsd: body.budgetUsd as number }), ...(body.nodes !== undefined && { nodes: body.nodes as Record<string, NodeLimits> }) }
}

// The Run named by ref, if it is still going, and its state.
async function goingRun(log: SqliteEventLog, load: FlowLoader, ref: string): Promise<{ state: RunState } | Exclude<Limited, { kind: "applied" | "queued" }>> {
  const resolved = resolveRun(log, ref)
  if (resolved.kind !== "run") return resolved
  const { run } = resolved
  if (run.status !== "running" && run.status !== "waiting") return { kind: "finished", runId: run.id, status: run.status }
  const state = await stateOf(log, load, run)

  return typeof state === "string" ? { kind: "refused", runId: run.id, reason: state } : { state }
}

// The limits in force on any Run, finished or not.
export async function readLimits(log: SqliteEventLog, load: FlowLoader, ref: string): Promise<{ kind: "found"; limits: LimitsInForce } | Resolved | { kind: "refused"; reason: string }> {
  const resolved = resolveRun(log, ref)
  if (resolved.kind !== "run") return resolved
  const state = await stateOf(log, load, resolved.run)

  return typeof state === "string" ? { kind: "refused", reason: state } : { kind: "found", limits: limitsInForce(state) }
}

// Posts the change for the live holder of the run's lease through fl0.db (ADR 0006), or, with nobody driving it, applies it here.
export async function limitRun(db: Db, log: SqliteEventLog, load: FlowLoader, ref: string, change: LimitChange, by: string): Promise<Limited> {
  const going = await goingRun(log, load, ref)
  if (!("state" in going)) return going
  const { state } = going
  const runId = state.runId
  const problem = limitProblem(state, change)
  if (problem) return { kind: "refused", runId, reason: problem }

  const leases = new RunLeases(db, `limit:${process.pid}:${randomUUID().slice(0, 8)}`)
  if (!leases.acquire(runId)) {
    new RunChanges(db).request(runId, { ...change, by })

    return { kind: "queued", runId, owner: leases.holder(runId) ?? "its owner" }
  }
  try {
    log.append({ kind: "run.limits", runId, ...change, by })
  } finally {
    leases.release(runId)
  }

  return { kind: "applied", runId, before: limitsInForce(state), after: limitsInForce(new RunState(state.flow, runId, log.read(runId))), spentUsd: state.spentUsd }
}

const usd = (n: number | undefined) => (n === undefined ? "-" : `$${n}`)
const short = (runId: string) => runId.slice(0, 8)

// One line for what changed: run 4eb6a602: budget $13 → $25 ($11.20 spent)
export function formatApplied({ runId, before, after, spentUsd }: Extract<Limited, { kind: "applied" }>): string {
  const parts: string[] = []
  if (before.budget.usd !== after.budget.usd) parts.push(`budget ${usd(before.budget.usd)} → ${usd(after.budget.usd)}`)
  for (const [id, now] of Object.entries(after.nodes)) {
    const was = before.nodes[id]
    if (was?.budgetUsd !== now.budgetUsd) parts.push(`${id} budget ${usd(was?.budgetUsd)} → ${usd(now.budgetUsd)}`)
    if (was?.maxAttempts !== now.maxAttempts) parts.push(`${id} attempts ${was?.maxAttempts ?? "-"} → ${now.maxAttempts ?? "-"}`)
  }

  return `run ${short(runId)}: ${parts.join(", ") || "no change"} ($${spentUsd.toFixed(2)} spent)`
}

const clock = (at: string) => {
  const d = new Date(at)

  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}

// Where a limit came from: fl0.yaml's own events, or the person who set it.
const source = (s: SetBy) => (s.by === "fl0.yaml" ? "from fl0.yaml" : `set by ${s.by} ${clock(s.at!)}`)

// The sources of a Node's fields that aren't the Flow's, as "; budget from fl0.yaml, attempts set by sam 21:14".
function nodeSources(l: NodeLimitsInForce): string {
  const parts = [l.set?.budgetUsd && `budget ${source(l.set.budgetUsd)}`, l.set?.maxAttempts && `attempts ${source(l.set.maxAttempts)}`].filter(Boolean)

  return parts.length ? `; ${parts.join(", ")}` : ""
}

// The table fl0 limit <run> prints: each limit in force, the Flow's beside it, and who set it when that wasn't the Flow.
export function formatLimits(limits: LimitsInForce): string {
  const nodeValue = (l: NodeLimits) => [l.budgetUsd !== undefined && usd(l.budgetUsd), l.maxAttempts !== undefined && `${l.maxAttempts} attempts`].filter(Boolean).join(", ")
  const rows: [string, string, string][] = [
    ["budget", usd(limits.budget.usd), `(Flow: ${usd(limits.budget.flowUsd)}${limits.budget.by ? `, ${source(limits.budget)}` : ""})`],
    ...Object.entries(limits.nodes).map(([id, l]): [string, string, string] => [id, nodeValue(l), `(Flow: ${usd(l.flow.budgetUsd)}, ${l.flow.maxAttempts ?? "-"}${nodeSources(l)})`]),
  ]
  const nameWidth = Math.max(9, ...rows.map(r => r[0].length + 1))
  const valueWidth = Math.max(15, ...rows.map(r => r[1].length + 1))

  return rows.map(([name, value, flow]) => `${name.padEnd(nameWidth)}${value.padEnd(valueWidth)}${flow}`).join("\n")
}
