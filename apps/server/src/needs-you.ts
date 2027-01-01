import type { RunDismissals, RunSummary, SqliteEventLog } from "@fl0/db"
import { RunState, budgetStopped, retryableOf } from "@fl0/engine"
import type { FlowLoader } from "./waiting.ts"

// How Needs you sorts what went wrong; each has its own main action.
export type Cause = "out-of-tries" | "budget" | "merge-conflict" | "other"

// A Run that needs a person: one that failed, or one waiting on an answer. at is its last event, for newest first.
export type NeedsYouItem = {
  runId: string
  flowId: string
  subject?: string
  flowName?: string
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
  // The ending listed, which a dismissal names so it can't hide a later one.
  finishedAt?: string
}

// cache keeps each ended Run's item by the ending it was read at, so a poll reads only Runs that ended since.
type Deps = { log: SqliteEventLog; dismissals: RunDismissals; load: FlowLoader; cache?: Map<string, { finishedAt?: string; item?: NeedsYouItem }> }

const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/

// Failed top-level Runs nobody dismissed, and Runs waiting on a person, newest first. Stuck Runs don't count yet.
// A failed child shows through its parent, which fails with it; a budget stop is a Run stopped, not failed, so it is read too.
// A Run someone stopped is theirs already: it is left out by its reason, before its events are read.
export async function needsYou({ log, dismissals, load, cache = new Map() }: Deps): Promise<NeedsYouItem[]> {
  const ended = log.runs({ status: ["failed", "stopped"] }).filter(r => !r.parent && (r.status === "failed" || budgetStopped(r.reason)))
  const dismissed = dismissals.dismissed(ended)
  const cached = async (run: RunSummary) => {
    const hit = cache.get(run.id)
    if (hit && hit.finishedAt === run.finishedAt) return hit.item
    const item = await failedItem(log, load, run)
    cache.set(run.id, { finishedAt: run.finishedAt, item })

    return item
  }
  const items = await Promise.all([
    ...ended.filter(r => !dismissed.has(r.id)).map(cached),
    ...log.runs({ status: ["waiting"] }).map(r => waitingItem(log, load, r)),
  ])

  return items.filter((i): i is NeedsYouItem => i !== undefined).sort((a, b) => b.at.localeCompare(a.at))
}

async function stateOf(log: SqliteEventLog, load: FlowLoader, run: RunSummary) {
  const flow = await load(run.flowId, run.flowVersion, run.id, run.flowHash)

  return flow && new RunState(flow, run.id, log.read(run.id))
}

// flowName names a row that has no subject, as the Runs list does.
const base = (run: RunSummary, state: RunState) => ({ runId: run.id, flowId: run.flowId, flowName: state.flow.name, ...(run.subject && { subject: run.subject }), at: state.events.at(-1)?.at ?? run.startedAt })

const clip = (text: string) => (text.length > 120 ? `${text.slice(0, 119)}…` : text)

// A reason the engine starts with the Node's id, as "boom: exited 3", said with its label, the name a person sees.
function labelled(state: RunState, reason: string): string {
  const node = state.flow.nodes.find(n => reason.startsWith(`${n.id}: `))

  return node?.label ? `${node.label}: ${reason.slice(node.id.length + 2)}` : reason
}

async function failedItem(log: SqliteEventLog, load: FlowLoader, run: RunSummary): Promise<NeedsYouItem | undefined> {
  const state = await stateOf(log, load, run)
  if (!state) return undefined
  const what = whatWentWrong(state, run.reason)
  // A stop that didn't leave the budget short isn't one to act on, whatever its reason said.
  if (run.status === "stopped" && what.cause !== "budget") return undefined

  return { ...base(run, state), kind: "failed", ...what, ...(run.finishedAt && { finishedAt: run.finishedAt }) }
}

// The one reading of what went wrong, for a Needs you row and for GET /api/runs/:id/retry, which the What went wrong panel reads.
export function whatWentWrong(state: RunState, reason: string | undefined): { cause: Cause; causeText: string; stoppedAt?: string; pr?: string } {
  const can = retryableOf(state)
  const label = (id?: string) => state.flow.nodes.find(n => n.id === id)?.label || id
  const stoppedAt = can.from ?? state.stoppedAt()
  const why = reason ?? ""
  const [cause, causeText]: [Cause, string] =
    can.spentEdge || can.limitEdge ? ["out-of-tries", `ran out of rounds at ${label(stoppedAt)}`]
    : !can.ok && can.needs === "budget" ? ["budget", "its budget is spent"]
    : /conflict/i.test(why) ? ["merge-conflict", "a merge conflict"]
    : ["other", clip(labelled(state, why)) || "it failed"]
  const pr = prOf(state)

  return { cause, causeText, ...(stoppedAt && { stoppedAt }), ...(pr && { pr }) }
}

async function waitingItem(log: SqliteEventLog, load: FlowLoader, run: RunSummary): Promise<NeedsYouItem | undefined> {
  const state = await stateOf(log, load, run)
  const wait = state?.waiting()[0]
  if (!state || !wait) return undefined

  return { ...base(run, state), kind: "waiting", nodeId: wait.nodeId, until: wait.until, asks: wait.asks, ...(wait.question && { question: wait.question }), ...(wait.options && { options: wait.options }) }
}

// The pull request the Run was started for or opened: a trigger's or Node output's own url field, or its pr's, the last one named.
// A link quoted inside other text, such as a review's findings, isn't the Run's.
function prOf(state: RunState): string | undefined {
  const own = (value: unknown): string | undefined => {
    if (!value || typeof value !== "object") return undefined
    const o = value as Record<string, unknown>
    for (const key of ["url", "html_url", "prUrl", "pr", "pullRequest"]) {
      const v = o[key]
      if (typeof v === "string" && PR_URL.test(v) && v.match(PR_URL)![0] === v) return v
      if (v && typeof v === "object" && key !== "url" && key !== "html_url") return own(v)
    }
    return undefined
  }
  const found = state.events.flatMap(e => (e.kind === "run.started" ? [own(e.trigger), own((e.trigger as { pr?: unknown } | null)?.pr)] : e.kind === "node.finished" ? [own(e.output)] : []))

  return found.filter(Boolean).at(-1)
}
