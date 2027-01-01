import type { RunDismissals, RunSummary, SqliteEventLog } from "@fl0/db"
import { RunState, retryableOf } from "@fl0/engine"
import type { FlowLoader } from "./waiting.ts"

// How Needs you sorts what went wrong; each has its own main action.
export type Cause = "out-of-tries" | "budget" | "merge-conflict" | "other"

// A Run that needs a person: one that failed, or one waiting on an answer. at is its last event, for newest first.
export type NeedsYouItem = {
  runId: string
  flowId: string
  subject?: string
  kind: "failed" | "waiting"
  at: string
  cause?: Cause
  causeText?: string
  stoppedAt?: string
  question?: string
  nodeId?: string
  // What the waiting Node asks, so it can be answered from the list.
  until?: string
  options?: unknown
  asks?: unknown[]
  pr?: string
}

type Deps = { log: SqliteEventLog; dismissals: RunDismissals; load: FlowLoader }

const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/

// Failed top-level Runs nobody dismissed, and Runs waiting on a person, newest first. Stuck Runs don't count yet.
// A failed child shows through its parent, which fails with it; a budget stop is a Run stopped, not failed, so it is read too.
export async function needsYou({ log, dismissals, load }: Deps): Promise<NeedsYouItem[]> {
  const ended = log.runs({ status: ["failed", "stopped"] }).filter(r => !r.parent)
  const dismissed = dismissals.dismissed(ended)
  const items = await Promise.all([
    ...ended.filter(r => !dismissed.has(r.id)).map(r => failedItem(log, load, r)),
    ...log.runs({ status: ["waiting"] }).map(r => waitingItem(log, load, r)),
  ])

  return items.filter((i): i is NeedsYouItem => i !== undefined).sort((a, b) => b.at.localeCompare(a.at))
}

async function stateOf(log: SqliteEventLog, load: FlowLoader, run: RunSummary) {
  const flow = await load(run.flowId, run.flowVersion, run.id, run.flowHash)

  return flow && new RunState(flow, run.id, log.read(run.id))
}

const base = (run: RunSummary, state: RunState) => ({ runId: run.id, flowId: run.flowId, ...(run.subject && { subject: run.subject }), at: state.events.at(-1)?.at ?? run.startedAt })

async function failedItem(log: SqliteEventLog, load: FlowLoader, run: RunSummary): Promise<NeedsYouItem | undefined> {
  const state = await stateOf(log, load, run)
  if (!state) return undefined
  const can = retryableOf(state)
  const budget = !can.ok && can.needs === "budget"
  // A Run someone stopped is theirs already; only one that ran out of budget needs them.
  if (run.status === "stopped" && !budget) return undefined
  const label = (id?: string) => state.flow.nodes.find(n => n.id === id)?.label || id
  const stoppedAt = can.from ?? state.stoppedAt()
  const spent = can.spentEdge ?? can.limitEdge
  const reason = run.reason ?? ""
  const [cause, causeText]: [Cause, string] =
    spent ? ["out-of-tries", `ran out of rounds at ${label(stoppedAt)}`]
    : budget ? ["budget", "its budget is spent"]
    : /conflict/i.test(reason) ? ["merge-conflict", "a merge conflict"]
    : ["other", reason.length > 120 ? `${reason.slice(0, 119)}…` : reason || "it failed"]
  const pr = prOf(state)

  return { ...base(run, state), kind: "failed", cause, causeText, ...(stoppedAt && { stoppedAt }), ...(pr && { pr }) }
}

async function waitingItem(log: SqliteEventLog, load: FlowLoader, run: RunSummary): Promise<NeedsYouItem | undefined> {
  const state = await stateOf(log, load, run)
  const wait = state?.waiting()[0]
  if (!state || !wait) return undefined

  return { ...base(run, state), kind: "waiting", nodeId: wait.nodeId, until: wait.until, asks: wait.asks, ...(wait.question && { question: wait.question }), ...(wait.options && { options: wait.options }) }
}

// The pull request the Run opened or was started for, from its trigger or what its Nodes output, as the last one named.
function prOf(state: RunState): string | undefined {
  const found = state.events.flatMap(e => (e.kind === "run.started" || e.kind === "node.finished" ? [JSON.stringify(e.kind === "run.started" ? e.trigger : e.output)?.match(PR_URL)?.[0]] : []))

  return found.filter(Boolean).at(-1)
}
