import type { NeedsYouItem } from "./needsYou.ts"
import type { ChangedTrigger, Flow, FlowSuggestEvent, FlowSuggestRequest, HumanAnswer, Issue, OutputCatalog, SubflowOutput, SuggestRequest, TriggerInput } from "@fl0/graph"
import { readNdjson } from "./flowSuggest.ts"
import type { RetryInfo } from "./retryForm.ts"
import type { Period } from "./route.ts"
import type { RunDetail, RunSummary } from "./runLog.ts"
import type { SkillInfo } from "./skills.ts"

// dir is the folder this fl0 works on and home the user's home folder; an older server may send neither.
export type Health = { ok: boolean; dir?: string; home?: string }

// The fl0 release the server runs, absent in a development checkout; latest and its notes' url only when a newer one is out.
export type VersionInfo = { version?: string; latest?: string; url?: string }

// enabled is the Flow's switch: off, its triggers start no Runs (ADR 0023).
// kind is absent from an older server; a Subflow also lists its version, inputs, outputs and the Flows that use it (ADR 0031).
export type FlowSummary = {
  id: string; name: string; ok: boolean; enabled: boolean; kind?: "flow" | "subflow"; kindless?: true; version?: number
  inputs?: TriggerInput[]; outputs?: SubflowOutput[]; usedBy?: string[]
  // The names of its agents that resume their session; left out when none does.
  resuming?: string[]
}

// A server older than this canvas gives no finished.
export type DayStats = { day: string; runs: number; finished?: number; avgCostUsd: number | null; successRate: number | null; tokensIn: number | null; tokensOut: number | null; cacheRate: number | null }
export type WeekStats = { runs: number; successRate: number | null; costPerRunUsd: number | null; medianSec: number | null }

// One Flow's figures over a period, as GET /api/flows/stats gives them; mirrors the server's, which the web does not import.
// How a reviewer agent's verdicts lined up with the person's first PR review; falseApproves are the Runs it approved and the person sent back.
export type ReviewerCounts = {
  runs: number
  paired: number
  agreed: number
  bothPass: number
  falseApproves: string[]
  falseRejects: number
  bothFail: number
  truePassRate: number | null
  trueFailRate: number | null
  costPerRunUsd: number
}

export type ReviewerAgreement = ReviewerCounts & { nodeId: string; byVersion: (ReviewerCounts & { flowVersion: number })[] }

export type FlowStats = {
  id: string
  name: string
  version: number
  enabled: boolean
  // Set while fl0 has the Flow off after failed Runs in a row, with those Runs (ADR 0034).
  pausedBy?: { by: string; runIds: string[] }
  // A Subflow has no switch; absent from an older server.
  kind?: "flow" | "subflow"
  // detail is what fl0 flows prints: manual, cron <expression>, or adapter <name> <event> (config).
  trigger: { kind: string; detail: string }
  runs: number
  byStatus: Record<"succeeded" | "failed" | "stuck" | "stopped" | "running" | "waiting", number>
  timeSec: { median: number | null; p90: number | null }
  costUsd: { total: number; avg: number; perSuccess: number | null; wasted: number }
  // Summed over the Runs that recorded tokens; runs counts those.
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number; runs: number }
  // Oldest first, ending today; over all time it starts at the Flow's own first Run.
  perDay: number[]
  // The same days as perDay, day as a UTC YYYY-MM-DD; null where no Run of the day says.
  daily: DayStats[]
  // The last 7 UTC days and the 7 before, whatever the period.
  weekOnWeek: { last: WeekStats; prior: WeekStats }
  budget?: { runsWithBudget: number; hit: number; maxUsedPct: number; medianUsedPct: number }
  lastRunAt: string | null
  // liveAt is the version's first Run's start.
  versions: { version: number; runs: number; successRate: number | null; medianSec: number | null; avgCostUsd: number; liveAt: string }[]
  nodes: { id: string; type: string; costUsd: number; timeSec: number; failures: number }[]
  endings: { reason: string; runs: number }[]
  reworkRuns: number
  // Each reviewer agent against the person's first review of the Run's PR; left out when no agent gave a verdict.
  reviewers?: ReviewerAgreement[]
}

export type SwitchResult = { ok: true; enabled: boolean } | { ok: false; error: string }

// The Flow a Run ran on. exact is false when that version was never recorded, and the Flow's current file stands in.
export type RunFlow = { flow: Flow; exact: boolean }

export type FlowEntry =
  | { id: string; ok: true; flow: Flow }
  | { id: string; ok: false; issues: Issue[] }

// One page of a list, newest first; next is the cursor for the page after it, left out on the last.
export type Page<T> = { items: T[]; next?: string }

// A page of Runs, with since to poll from for what changes after it was read.
export type RunsPage = Page<RunSummary> & { since: string }

// The Runs with events since a poll's token; reset when too many changed to send, so the list is read afresh.
export type RunsSince = { items: RunSummary[]; since: string; reset?: true }

// What GET /api/runs narrows to: a Flow, a Run id or its prefix, statuses, words to find and how many days back.
export type RunsQuery = { flow?: string; run?: string; status?: readonly string[]; q?: string; days?: string; limit?: number; cursor?: string }

function runsPath({ flow, run, status, q, days, limit, cursor }: RunsQuery): string {
  const params = new URLSearchParams()
  if (flow) params.set("flow", flow)
  if (run) params.set("run", run)
  if (status?.length) params.set("status", status.join(","))
  if (q) params.set("q", q)
  if (days) params.set("days", days)
  if (limit) params.set("limit", String(limit))
  if (cursor) params.set("cursor", cursor)
  const query = params.toString()

  return query ? `/api/runs?${query}` : "/api/runs"
}

// A ticket in a Flow's queue; url opens it on its board, and stacksOn is the blocker in review whose PR it builds on.
export type QueuedTicket = { key: string; title: string; url?: string; stacksOn?: { key: string; url?: string; pr: number; prUrl?: string } }
// Blocked by none means the blockers couldn't be read.
export type QueueHold = { kind: "blocked"; by: { key: string; url?: string }[] } | { kind: "label"; label: string }
export type FlowQueue = { ready: QueuedTicket[]; skipped: (QueuedTicket & { hold: QueueHold })[] }
// null when no queue starts the Flow (or the Node isn't one); an error when its board couldn't be read.
export type QueueAnswer = { queue: FlowQueue | null } | { error: string }

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path)
  if (!res.ok) throw new Error(`${path}: ${res.status}`)

  return res.json() as Promise<T>
}

// What a save answers: the flow as the server wrote it, or why it refused, with the issues when the flow was invalid.
export type SaveResult =
  | { ok: true; flow: Flow }
  | { ok: false; status: number; error: string; issues: Issue[] }

// The note goes to the version history beside the Flow, not into it.
// `restoredFrom` names the old version a restored draft came from, for the history row; neither it nor the note reaches the file.
async function putFlow(flow: Flow, note?: string, restoredFrom?: { version: number; hash: string | null }): Promise<SaveResult> {
  const res = await fetch(`/api/flows/${flow.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...flow, ...(note && { note }), ...(restoredFrom && { restoredFrom }) }),
  })
  const body = (await res.json().catch(() => ({}))) as { flow?: Flow; error?: string; issues?: Issue[] }

  if (res.ok && body.flow) return { ok: true, flow: body.flow }

  return { ok: false, status: res.status, error: body.error ?? `save failed: ${res.status}`, issues: body.issues ?? [] }
}

// Answers a waiting human node; the run goes on on the server.
async function postAnswer(runId: string, nodeId: string, answer: HumanAnswer, wait?: number): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await fetch(`/api/runs/${runId}/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nodeId, answer, wait }),
  })
  if (res.ok) return { ok: true }
  const body = (await res.json().catch(() => ({}))) as { error?: string }

  return { ok: false, error: body.error ?? `answer failed: ${res.status}` }
}

// Switches a Flow's triggers on or off in this fl0.
async function postEnabled(id: string, enabled: boolean): Promise<SwitchResult> {
  const res = await fetch(`/api/flows/${encodeURIComponent(id)}/enabled`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled }),
  })
  const body = (await res.json().catch(() => ({}))) as { enabled?: boolean; error?: string }
  if (res.ok) return { ok: true, enabled: body.enabled ?? enabled }

  return { ok: false, error: body.error ?? `the switch failed: ${res.status}` }
}

// What a stop answers: the Run's owner was asked or it was recorded stopped, it had finished already, or why the server refused.
export type StopResult = { ok: true; asked: boolean; owner?: string } | { ok: false; finished: string } | { ok: false; error: string }

// Stops a Run that is going; no name is sent, so the server names its own login.
async function postStop(runId: string): Promise<StopResult> {
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" })
  const body = (await res.json().catch(() => ({}))) as { asked?: boolean; owner?: string; status?: string; error?: string }
  if (res.ok) return { ok: true, asked: body.asked === true, ...(body.owner && { owner: body.owner }) }
  if (res.status === 409 && body.status) return { ok: false, finished: body.status }

  return { ok: false, error: body.error ?? `stop failed: ${res.status}` }
}

// A Run's limits as GET /api/runs/:id/limits gives them; mirrors the server's, which the web does not import.
export type NodeLimitValues = { budgetUsd?: number; maxAttempts?: number }
type SetBy = { by?: string; at?: string }
// set says who set each field; a field it leaves out is the Flow's.
export type NodeLimitsInForce = NodeLimitValues & SetBy & { flow: NodeLimitValues; set?: { [K in keyof NodeLimitValues]?: SetBy } }
export type LimitsInForce = { runId: string; spentUsd: number; budget: { usd: number; flowUsd: number } & SetBy; nodes: Record<string, NodeLimitsInForce> }
export type LimitChange = { budgetUsd?: number; nodes?: Record<string, NodeLimitValues> }

// Applied here, queued for the process driving the Run (a 202), or refused with the server's reason.
export type SetLimitsResult = { kind: "applied"; limits: LimitsInForce } | { kind: "queued" } | { kind: "refused"; reason: string }

async function postLimits(runId: string, change: LimitChange): Promise<SetLimitsResult> {
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/limits`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(change),
  })
  const body = (await res.json().catch(() => ({}))) as { limits?: LimitsInForce; error?: string }
  if (res.status === 202) return { kind: "queued" }
  if (res.ok && body.limits) return { kind: "applied", limits: body.limits }

  return { kind: "refused", reason: body.error ?? `changing the limits failed: ${res.status}` }
}

export type Posted = { ok: true; runId: string } | { ok: false; error: string }
export type RunLimits = { budgetUsd?: number; nodes?: Record<string, { budgetUsd?: number; maxAttempts?: number }> }

// POSTs JSON and answers the Run's id, or the server's refusal word for word so a form can show it.
async function postRun(path: string, body: unknown): Promise<Posted> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  const json = (await res.json().catch(() => ({}))) as { runId?: string; error?: string }
  if (res.ok && json.runId) return { ok: true, runId: json.runId }

  return { ok: false, error: json.error ?? `the server answered ${res.status}` }
}

const postRetry = (runId: string, ask: { from?: string } & RunLimits) => postRun(`/api/runs/${encodeURIComponent(runId)}/retry`, ask)
const postStart = (flowId: string, body: { trigger: unknown; limits?: RunLimits }) => postRun(`/api/flows/${encodeURIComponent(flowId)}/runs`, body)

export type SuggestResult = { ok: true; suggestion: string | string[] } | { ok: false; error: string }

// Asks Claude, through the server, for a field's value; nothing is saved. Aborting the signal cancels the request.
async function postSuggest(req: SuggestRequest, signal?: AbortSignal): Promise<SuggestResult> {
  const res = await fetch("/api/suggest", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req),
    signal,
  })
  const body = (await res.json().catch(() => ({}))) as { suggestion?: string | string[]; error?: string }
  if (res.ok && body.suggestion !== undefined) return { ok: true, suggestion: body.suggestion }

  return { ok: false, error: body.error ?? `the suggestion failed: ${res.status}` }
}

// Asks Claude, through the server, for a whole Flow, yielding what it does as it goes; a refusal comes as one error event.
// Aborting the signal ends the request, and the loop over it throws an AbortError.
async function* postSuggestFlow(req: FlowSuggestRequest, signal?: AbortSignal): AsyncGenerator<FlowSuggestEvent> {
  const res = await fetch("/api/suggest/flow", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req),
    signal,
  })
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => ({}))) as { error?: string }

    return void (yield { type: "error", message: body.error ?? `the Flow suggestion failed: ${res.status}` })
  }

  for await (const event of readNdjson(res.body)) yield event as FlowSuggestEvent
}

// A Run's Event stream: it replays the Run's Events, then sends each new one until run.finished.
export const socketUrl = (runId: string) => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/runs/${encodeURIComponent(runId)}`

// A version as the history lists it, mirrored from @fl0/db, which the browser can't import, with how many Runs started on it.
export type VersionSummary = {
  version: number
  hash: string | null
  savedAt: string
  source: "canvas" | "file" | "git" | "restore" | "run" | null
  by: string | null
  note: string | null
  // The other Flow a copy came from; null when the parent is an earlier version of this one.
  parentId: string | null
  parentVersion: number | null
  parentHash: string | null
  runs: number
}

export type VersionDetail = Omit<VersionSummary, "runs"> & { flow: Flow }

export type CopyResult =
  | { ok: true; flow: Flow; changedTriggers: ChangedTrigger[] }
  | { ok: false; status: number; error: string }

// Saves an old version as v1 of a new Flow; the server makes its adapter and cron triggers manual.
async function postCopy(id: string, version: number, newId: string, opts: { hash?: string | null; name?: string } = {}): Promise<CopyResult> {
  const res = await fetch(`${versionPath(id, version)}/copy`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: newId, ...(opts.hash && { hash: opts.hash }), ...(opts.name && { name: opts.name }) }),
  })
  const body = (await res.json().catch(() => ({}))) as { flow?: Flow; changedTriggers?: ChangedTrigger[]; error?: string }
  if (res.ok && body.flow) return { ok: true, flow: body.flow, changedTriggers: body.changedTriggers ?? [] }

  return { ok: false, status: res.status, error: body.error ?? `the copy failed: ${res.status}` }
}

// One row of fl0 scorecard: a Flow version's finished Runs, on one graph when they named it.
export type ScorecardRow = {
  flowVersion: number
  flowHash?: string
  runs: number
  statuses: { succeeded: number; failed: number; stuck: number; stopped: number }
  // statuses says how the Runs ended at the Node: failed at it, stuck in it, or stopped on it.
  endings: { nodeId: string; runs: number; statuses: Partial<Record<"succeeded" | "failed" | "stuck" | "stopped", number>> }[]
  costUsd: { median: number; p90: number }
  durationMs: { median: number; p90: number }
  prs: { runs: number; merged: number; closed: number; open: number; unknown: number }
  // The versions the server folded into this row because they share a graph (≡).
  versions?: number[]
}

// smallSample is the scorecard's own threshold for counts over percentages, so the canvas doesn't keep a second one.
export type Scorecard = { smallSample: number; rows: ScorecardRow[] }

const versionPath = (id: string, version: number, hash?: string | null) =>
  `/api/flows/${encodeURIComponent(id)}/versions/${version}${hash ? `?hash=${encodeURIComponent(hash)}` : ""}`

// One agent Node holding, or waiting for, one of the folder's agent slots.
export type AgentSlotHolder = { runId: string; flowId: string; nodeId: string; provider: string }

// GET /api/agents/slots: max is left out when fl0.yaml's agents block sets no limit.
export type AgentSlotsInUse = { inUse: number; max?: number; byProvider: Record<string, { inUse: number; max?: number }>; holders: AgentSlotHolder[]; queued: AgentSlotHolder[] }

export const api = {
  needsYou: () => getJson<NeedsYouItem[]>("/api/needs-you"),
  // undo takes a dismissal back; finishedAt is the ending dismissed, which the server refuses once the Run has ended again.
  dismiss: async (runId: string, { undo = false, finishedAt }: { undo?: boolean; finishedAt?: string } = {}) => {
    const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/dismiss`, { method: undo ? "DELETE" : "POST", ...(finishedAt && { body: JSON.stringify({ finishedAt }), headers: { "content-type": "application/json" } }) })
    if (res.ok) return
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(body.error ?? `dismiss failed: ${res.status}`)
  },
  agentSlots: () => getJson<AgentSlotsInUse>("/api/agents/slots"),
  versions: (id: string, cursor?: string) => getJson<Page<VersionSummary>>(`/api/flows/${encodeURIComponent(id)}/versions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`),
  scorecard: (id: string, { last, merged }: { last: number; merged: boolean }) =>
    getJson<Scorecard>(`/api/flows/${encodeURIComponent(id)}/scorecard?last=${last}${merged ? "&merged=1" : ""}`),
  version: (id: string, version: number, hash?: string | null) => getJson<VersionDetail>(versionPath(id, version, hash)),
  health: () => getJson<Health>("/api/health"),
  release: () => getJson<VersionInfo>("/api/version"),
  flows: () => getJson<FlowSummary[]>("/api/flows"),
  flowStats: (days: Period) => getJson<FlowStats[]>(`/api/flows/stats?days=${days}`),
  setEnabled: postEnabled,
  flow: (id: string) => getJson<FlowEntry>(`/api/flows/${id}`),
  flowQueue: (id: string, node?: string) => getJson<QueueAnswer>(`/api/flows/${encodeURIComponent(id)}/queue${node ? `?node=${encodeURIComponent(node)}` : ""}`),
  save: putFlow,
  copyVersion: postCopy,
  skills: () => getJson<SkillInfo[]>("/api/skills"),
  catalog: () => getJson<OutputCatalog>("/api/catalog"),
  channels: () => getJson<Record<string, Record<string, unknown>>>("/api/channels"),
  runs: (query: RunsQuery = {}) => getJson<RunsPage>(runsPath(query)),
  runsSince: (since: string) => getJson<RunsSince>(`/api/runs?since=${encodeURIComponent(since)}`),
  run: (id: string) => getJson<RunDetail>(`/api/runs/${encodeURIComponent(id)}`),
  runFlow: (id: string) => getJson<RunFlow>(`/api/runs/${encodeURIComponent(id)}/flow`),
  limits: (id: string) => getJson<LimitsInForce>(`/api/runs/${encodeURIComponent(id)}/limits`),
  setLimits: postLimits,
  answer: postAnswer,
  stop: postStop,
  retryInfo: (id: string) => getJson<RetryInfo>(`/api/runs/${encodeURIComponent(id)}/retry`),
  retry: postRetry,
  start: postStart,
  suggest: postSuggest,
  suggestFlow: postSuggestFlow,
}
