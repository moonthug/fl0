// The fields of the engine's Runs and events the Last run tab reads; the web does not import the engine.
export type RunSummary = {
  id: string
  flowId: string
  flowVersion: number
  // Which file the Run ran; differs from another Run's on one version when the Flow was edited in place.
  flowHash?: string
  status: string
  startedAt: string
  finishedAt?: string
  // Set while it waits for a time, as for a usage limit's reset, not for a person: when it goes on by itself.
  pausedUntil?: string
  // Why the Run ended as it did, such as who stopped it.
  reason?: string
  // That reason grouped as the Flow stats group it, for the Runs behind one bar of the Flows page.
  ending?: string
  overspentUsd?: number
  // What the Run is about, from its trigger: a ticket key and title, a pull request, a schedule.
  subject?: string
  // What it spent, the Run budget in force and the Flow's own, for the Runs list's meter; an older server sends none.
  spentUsd?: number
  budgetUsd?: number
  flowBudgetUsd?: number
  // The Run and subflow Node that started this one as a child Run; visit counts that Node's earlier visits, so 1 is its second round.
  parent?: { runId: string; nodeId: string; index?: number; visit?: number }
  // A child Run's outcome in a short phrase, such as "PR #199" or "changes asked", for its row under its parent.
  outcome?: string
  // When it last logged anything, and how many times it was retried, left out for never; an older server sends neither.
  lastEventAt?: string
  retries?: number
}

export type NodeLogEntry =
  | { kind: "text"; text: string }
  | { kind: "tool"; tool: string; input: string }
  | { kind: "tool-result"; tool?: string; text: string; error?: boolean }
  | { kind: "output"; stream: "stdout" | "stderr"; text: string }
  | { kind: "child"; index: number; total: number; runId: string; status: "running" | "succeeded" | "failed" | "stopped" }

// Tokens one attempt used; an event from before they were recorded has none, shown as — rather than 0.
export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }

type Stamp = { runId: string; seq: number; at: string }

// A Run holding one of the folder's agent slots, as node.queued names it.
export type SlotHolderView = { runId: string; flowId: string; nodeId: string }

export type RunEventView = Stamp &
  (
    | { kind: "node.started"; nodeId: string }
    | { kind: "node.log"; nodeId: string; entry: NodeLogEntry }
    | { kind: "node.finished"; nodeId: string; costUsd: number; tokens?: Tokens }
    | { kind: "node.failed"; nodeId: string; reason: string; costUsd?: number; tokens?: Tokens }
    | { kind: "node.waiting"; nodeId: string; until: string }
    | { kind: "node.queued"; nodeId: string; provider: string; holders: SlotHolderView[] }
    | { kind: "node.retrying"; nodeId: string; reason: string; costUsd?: number; tokens?: Tokens; until?: string }
    | { kind: "run.waiting"; nodeIds: string[]; until?: string; nodeId?: undefined }
    | { kind: "node.timed-out"; nodeId: string; reason: string }
    | { kind: "edge.taken"; edgeId: string; traversal: number; nodeId?: undefined }
    | { kind: "run.finished"; status: string; nodeId?: undefined }
    | { kind: "run.retried"; from: string; by: string; nodeId?: undefined }
    | { kind: string; nodeId?: string }
  )

// The payload the Run started with, as its run.started event records it.
export const runTrigger = (events: RunEventView[]): unknown => (events.find(e => e.kind === "run.started") as { trigger?: unknown } | undefined)?.trigger

export type RunDetail = RunSummary & { events: RunEventView[] }

export type NodeStatus = { kind: "running" } | { kind: "finished" } | { kind: "failed"; reason: string } | { kind: "waiting"; until: string }

// ended marks an attempt the engine will retry: it stays running in status, as the Node is, but its tokens are known.
export type NodeLog = { status: NodeStatus; costUsd: number; tokens?: Tokens; ended?: boolean; entries: NodeLogEntry[] }

// A Run the node ran in, with what it did on each pass.
export type NodeRun = { run: RunSummary; attempts: NodeLog[] }

// How far a Run went over its budget, shown beside it so an overrun can't pass unseen.
export function overrunOf(run: RunSummary): string | undefined {
  return run.overspentUsd ? `Over budget by $${run.overspentUsd.toFixed(2)}` : undefined
}

// A Run's line in the picker; kept short so the start time still shows at the inspector's width, with ⚠ for an overrun.
export function runLabel(run: RunSummary, latest: boolean): string {
  const started = new Date(run.startedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
  return `${latest ? "latest · " : ""}${run.id.slice(0, 8)} · ${run.status}${run.overspentUsd ? " ⚠" : ""} · ${started}`
}

// A Flow's Runs, newest first.
export function flowRuns(runs: RunSummary[], flowId: string): RunSummary[] {
  return runs.filter(r => r.flowId === flowId).sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0))
}

// What the node did in each attempt, in order: one per node.started, so a node a loop sent back keeps every pass.
export function nodeAttempts(events: RunEventView[], nodeId: string): NodeLog[] {
  const logs: NodeLog[] = []
  for (const e of events) {
    if (e.nodeId !== nodeId) continue
    if (e.kind === "node.started") {
      logs.push({ status: { kind: "running" }, costUsd: 0, entries: [] })
      continue
    }
    const log = logs.at(-1)
    if (!log) continue
    if (e.kind === "node.log") log.entries.push((e as Extract<RunEventView, { kind: "node.log" }>).entry)
    else if (e.kind === "node.finished") {
      const finished = e as Extract<RunEventView, { kind: "node.finished" }>
      log.status = { kind: "finished" }
      log.costUsd = finished.costUsd
      log.tokens = finished.tokens
    } else if (e.kind === "node.failed") {
      const failed = e as Extract<RunEventView, { kind: "node.failed" }>
      log.status = { kind: "failed", reason: failed.reason }
      // A failure ending an aborted retry backoff carries no cost; the retry already recorded it.
      log.costUsd = failed.costUsd ?? log.costUsd
      log.tokens = failed.tokens ?? log.tokens
    } else if (e.kind === "node.retrying") {
      const retrying = e as Extract<RunEventView, { kind: "node.retrying" }>
      log.costUsd = retrying.costUsd ?? 0
      log.tokens = retrying.tokens
      log.ended = true
    } else if (e.kind === "node.waiting") log.status = { kind: "waiting", until: (e as Extract<RunEventView, { kind: "node.waiting" }>).until }
  }

  return logs
}

// What the Node has spent over every attempt, as RunState sums it, so a retried attempt's cost isn't lost.
export function nodeSpentUsd(events: RunEventView[], nodeId: string): number {
  let usd = 0
  for (const e of events) {
    if (e.nodeId !== nodeId || !["node.finished", "node.failed", "node.retrying"].includes(e.kind)) continue
    usd += (e as { costUsd?: number }).costUsd ?? 0
  }

  return usd
}

// Attempts of the Node's current pass, or of its last if it hasn't started again: the engine counts attempts again on each pass.
export function passAttempts(events: RunEventView[], nodeId: string): number {
  let current = 0
  let last = 0
  for (const e of events) {
    if (e.nodeId !== nodeId) continue
    if (e.kind === "node.started") current++
    // A try that met a usage limit uses up no attempt.
    else if (e.kind === "node.retrying" && (e as { until?: string }).until) current--
    else if (e.kind === "node.finished") {
      last = current
      current = 0
    }
  }

  return current || last
}

// The first of runs (newest first) the node ran in, read one at a time: a newer Run may not have reached the node yet.
export async function newestNodeRun(runs: RunSummary[], nodeId: string, read: (runId: string) => Promise<RunEventView[]>): Promise<NodeRun | undefined> {
  for (const run of runs) {
    const attempts = nodeAttempts(await read(run.id), nodeId)
    if (attempts.length) return { run, attempts }
  }

  return undefined
}
