import type { SqliteEventLog } from "@fl0/db"
import { RunState, retryableOf, type Retryable } from "@fl0/engine"
import { limitChangeOf, limitProblem, resolveRun, type LimitChange, type Resolved } from "./limits.ts"
import { whatWentWrong, type Cause } from "./needs-you.ts"
import type { FlowLoader, HumanWaits } from "./waiting.ts"

// noCache: every `cache: "tree"` Node runs its command from the retry on.
export type RetryAsk = LimitChange & { from?: string; by: string; key?: string; noCache?: boolean }

type Started = Extract<Awaited<ReturnType<HumanWaits["retry"]>>, { kind: "retrying" }>

// What fl0 retry did: began driving the Run again here, or refused with a reason and nothing logged.
export type RetryOutcome = Started | { kind: "refused"; reason: string } | Exclude<Resolved, { kind: "run" }>

const short = (runId: string) => runId.slice(0, 8)

// The Run's state on its own Flow version, or why it can't be retried as it stands, before any process takes it.
async function stateOf(log: SqliteEventLog, load: FlowLoader, ref: string): Promise<{ state: RunState; run: Extract<Resolved, { kind: "run" }>["run"] } | RetryOutcome> {
  const resolved = resolveRun(log, ref)
  if (resolved.kind !== "run") return resolved
  const { run } = resolved
  if (run.status === "running" || run.status === "waiting") return { kind: "refused", reason: `run ${short(run.id)} is still ${run.status}; there is nothing to retry yet` }
  const flow = await load(run.flowId, run.flowVersion, run.id)
  if (!flow) return { kind: "refused", reason: `run ${short(run.id)}: ${run.flowId} v${run.flowVersion}, the Flow version it started on, can't be found` }

  return { state: new RunState(flow, run.id, log.read(run.id)), run }
}

// Reopens a finished Run that didn't succeed and drives it on in this process from `from` (ADR 0015); limits given come first.
export async function retryRun(log: SqliteEventLog, waits: HumanWaits, load: FlowLoader, ref: string, ask: RetryAsk): Promise<RetryOutcome> {
  const found = await stateOf(log, load, ref)
  if (!("state" in found)) return found
  const { from, by, key, noCache, ...change } = ask
  const limits = change.budgetUsd !== undefined || Object.keys(change.nodes ?? {}).length ? change : undefined
  const problem = limits && limitProblem(found.state, limits)
  if (problem) return { kind: "refused", reason: problem }

  return waits.retry(found.run, { by, ...(key && { key }), ...(from !== undefined && { from }), ...(limits && { limits }), ...(noCache && { noCache }) })
}

// Whether the Run can be retried, from which Node by default and keeping how many, as GET /api/runs/:id/retry answers.
// keptBy gives, for each Node the Run started, how many finished Nodes a retry from it keeps, by the engine's own cut.
export async function readRetryable(
  log: SqliteEventLog,
  load: FlowLoader,
  ref: string,
): Promise<{ kind: "found"; runId: string; retryable: Retryable; keptBy: Record<string, number>; cause: Cause; causeText: string; pr?: string } | RetryOutcome> {
  const found = await stateOf(log, load, ref)
  if (!("state" in found)) return found
  const { state } = found
  const keptBy = Object.fromEntries([...state.startedNodes()].map(id => [id, state.keptCount(id)]))

  // What went wrong as Needs you reads it, so the Run's panel shows the same cause and main action as its row.
  const { cause, causeText, pr } = whatWentWrong(state, found.run.reason)

  return { kind: "found", runId: found.run.id, retryable: retryableOf(state), keptBy, cause, causeText, ...(pr && { pr }) }
}

// A retry from a request body, or why it isn't one; the limits themselves are checked by limitProblem.
export function retryAskOf(body: { from?: unknown; budgetUsd?: unknown; nodes?: unknown; noCache?: unknown } | undefined, by: string): RetryAsk | string {
  if (body?.noCache !== undefined && typeof body.noCache !== "boolean") return "noCache must be true or false"
  if (body?.from !== undefined && (typeof body.from !== "string" || !body.from)) return "from must be a Node id"
  const change = body?.budgetUsd === undefined && body?.nodes === undefined ? {} : limitChangeOf(body)
  if (typeof change === "string") return change

  return { ...change, ...(typeof body?.from === "string" && { from: body.from }), ...(body?.noCache === true && { noCache: true }), by }
}

// run 4eb6a602: retrying from code-review · budget $13 → $20 · 6 Nodes kept, then what the retry doesn't undo.
export function formatRetry({ runId, from, kept, budget, limitEdge, spentEdge }: Pick<Started, "runId" | "from" | "kept" | "budget" | "limitEdge" | "spentEdge">): string {
  const parts = [`retrying from ${from}`, ...(budget.before !== budget.after ? [`budget $${budget.before} → $${budget.after}`] : []), `${kept} Node${kept === 1 ? "" : "s"} kept`]

  return [
    `run ${short(runId)}: ${parts.join(" · ")}`,
    ...(spentEdge ? [`From ${from}: ${spentEdge} ran out of rounds there, and Edge counts start again from 0.`] : []),
    ...(limitEdge ? [`From ${from}: where ${limitEdge} reached its limit, and Edge counts start again from 0.`] : []),
    `Not undone: whatever the Flow's failure path already did, such as a comment on a PR or a ticket moved. A store Node from ${from} onward acts again.`,
  ].join("\n")
}
