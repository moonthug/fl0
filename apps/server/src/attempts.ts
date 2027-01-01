import { BadCursor, decodeCursor, encodeCursor, isWhole, type PageAsk } from "@fl0/db"
import type { NodeInput, NodeLogEntry, RunEvent, Stamped } from "@fl0/engine"
import { maskDeep } from "./mask.ts"

type Tokens = Extract<RunEvent, { kind: "node.finished" }>["tokens"]

// durationMs is on a tool-result only: how long after its tool call it came.
export type AttemptLogEntry = NodeLogEntry & { at: string; durationMs?: number }

export type Outcome = {
  kind: "finished" | "failed" | "retrying" | "running" | "waiting"
  output?: unknown
  port?: string
  reason?: string
  cause?: string
  costUsd?: number
  tokens?: Tokens
  // The attempt a `cache: "tree"` Node reused instead of running: its Run, and its number among that Node's attempts there.
  cached?: { runId: string; attempt: number }
}

// One try at a Node; cursor is left out on the log's last page.
export type Attempt = { attempt: number; startedAt: string; endedAt?: string; input?: NodeInput; log: { cursor?: string; entries: AttemptLogEntry[] }; outcome: Outcome }

export type LogPage = { entries: AttemptLogEntry[]; cursor?: string }

// seq stays server-side: the cursor needs it, the client doesn't.
type Logged = { seq: number; entry: AttemptLogEntry }
type Whole = Omit<Attempt, "log"> & { entries: Logged[] }

const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

// read gives another Run's events, for the number of an attempt a cached one reused there.
function wholeAttempts(events: Stamped[], nodeId: string, read: (runId: string) => Stamped[] = () => events): Whole[] {
  const cachedOf = (e: Extract<Stamped, { kind: "node.finished" | "node.failed" }>) => {
    if (!e.cached) return undefined
    const { runId, seq } = e.cached
    const there = runId === e.runId ? events : read(runId)

    return { runId, attempt: there.filter(s => s.kind === "node.started" && s.nodeId === nodeId && s.seq < seq).length }
  }

  return attemptsIn(events, nodeId, cachedOf)
}

// How each of a Node's attempts went, oldest first, without its log or input; give it the events without their node.log lines to read a long Run fast.
export function outcomesOf(events: Stamped[], nodeId: string): Pick<Attempt, "attempt" | "startedAt" | "endedAt" | "outcome">[] {
  return attemptsIn(events, nodeId, () => undefined).map(({ attempt, startedAt, endedAt, outcome }) => ({ attempt, startedAt, ...(endedAt && { endedAt }), outcome }))
}

// Every attempt at a Node, oldest first, across retries and loop visits, with its whole log; a pass run.retried set aside still ran, so it stays.
function attemptsIn(events: Stamped[], nodeId: string, cachedOf: (e: Extract<Stamped, { kind: "node.finished" | "node.failed" }>) => Outcome["cached"]): Whole[] {
  const out: Whole[] = []
  let open: Whole | undefined
  // The attempt a node.timed-out closed, which a node.failed straight after it may still turn into a failure.
  let timedOut: Whole | undefined
  const close = (at: string, outcome: Outcome) => {
    if (!open) return
    open.endedAt = at
    open.outcome = defined(outcome)
    open = undefined
  }

  for (const e of events) {
    if (e.kind === "run.finished") {
      if (open) close(e.at, { kind: "failed", reason: e.reason })
      continue
    }
    // The Run fails over before it finishes, so its handler's finish must not decide this attempt.
    if (e.kind === "run.failed-over") {
      if (open) close(e.at, { kind: "failed", reason: e.reason, cause: e.cause })
      continue
    }
    if (!("nodeId" in e) || e.nodeId !== nodeId) continue
    const current = out.at(-1)
    switch (e.kind) {
      case "node.started":
        // An engine that lets a Node go logs nothing, so this start cut the last attempt off.
        close(e.at, { kind: "failed", reason: "cut off: the Node was started again before this attempt ended" })
        open = { attempt: out.length + 1, startedAt: e.at, ...(e.input !== undefined && { input: e.input }), entries: [], outcome: { kind: "running" } }
        out.push(open)
        break
      case "node.log":
        // Lines between this start and the Node's next one belong to it, even if they land after it closed.
        current?.entries.push({ seq: e.seq, entry: { ...e.entry, at: e.at } })
        break
      case "node.waiting":
        if (open) open.outcome = { kind: "waiting" }
        break
      case "node.answered":
        if (open) open.outcome = { kind: "running" }
        break
      case "node.retrying":
        close(e.at, { kind: "retrying", reason: e.reason, cause: e.cause, costUsd: e.costUsd, tokens: e.tokens })
        break
      case "node.finished":
        close(e.at, { kind: "finished", output: e.output, port: e.port, costUsd: e.costUsd, tokens: e.tokens, cached: cachedOf(e) })
        break
      case "node.failed":
        // Stopped while waiting to retry: no new start came, so the retried attempt is the failure, its cost already counted by node.retrying.
        if (!open && current?.outcome.kind === "retrying") {
          current.outcome = defined({ ...current.outcome, kind: "failed", reason: e.reason, cause: e.cause })
          break
        }
        // Timed out with no timeout edge to take: the engine logs node.timed-out on port timeout, then this failure, which decides the outcome.
        if (!open && current && current === timedOut) {
          current.outcome = defined({ kind: "failed", reason: e.reason, cause: e.cause, costUsd: e.costUsd, tokens: e.tokens })
          break
        }
        close(e.at, { kind: "failed", reason: e.reason, cause: e.cause, costUsd: e.costUsd, tokens: e.tokens, cached: cachedOf(e) })
        break
      case "node.timed-out":
        timedOut = open
        close(e.at, e.port ? { kind: "finished", port: e.port, reason: e.reason } : { kind: "failed", reason: e.reason })
        break
    }
  }
  for (const a of out) timeTools(a.entries)

  return out
}

// Pairs each tool-result with its call by id, or in an older log without ids with the oldest unanswered call of its name, over the whole attempt so paging can't split a pair.
function timeTools(entries: Logged[]) {
  const pending: Extract<AttemptLogEntry, { kind: "tool" }>[] = []
  for (const { entry } of entries) {
    if (entry.kind === "tool") {
      // ChatGPT logs a command's call again beside its result; the first one says when it started.
      const repeat = entry.id !== undefined ? pending.some(t => t.id === entry.id) : pending.some(t => t.id === undefined && t.tool === entry.tool && t.input === entry.input)
      if (!repeat) pending.push(entry)
      continue
    }
    if (entry.kind !== "tool-result") continue
    const i = entry.id !== undefined ? pending.findIndex(t => t.id === entry.id) : pending.findIndex(t => t.id === undefined && (entry.tool === undefined || t.tool === entry.tool))
    if (i < 0) continue
    const [call] = pending.splice(i, 1)
    entry.durationMs = Date.parse(entry.at) - Date.parse(call!.at)
  }
}

const logCursor = (attempt: number, seq: number) => encodeCursor({ a: attempt, s: seq })

// A log reads forward, so its pages go oldest first, unlike the lists of ADR 0022.
function pageFrom(a: Whole, afterSeq: number, limit: number): LogPage {
  const rest = a.entries.filter(l => l.seq > afterSeq)
  const page = rest.slice(0, limit)

  return { entries: page.map(l => l.entry), ...(rest.length > limit && page.length && { cursor: logCursor(a.attempt, page.at(-1)!.seq) }) }
}

// A Node's attempts, masked, each with the first page of its log.
export function attemptsOf(events: Stamped[], nodeId: string, mask: (text: string) => string, limit: number, read?: (runId: string) => Stamped[]): Attempt[] {
  return wholeAttempts(events, nodeId, read).map(({ entries, ...a }) => maskDeep({ ...a, log: pageFrom({ ...a, entries }, 0, limit) }, mask))
}

// The page of one attempt's log a cursor from attemptsOf, or an earlier page, points to.
export function attemptLogPage(events: Stamped[], nodeId: string, mask: (text: string) => string, ask: PageAsk & { cursor: string }): LogPage {
  const { a, s } = decodeCursor<{ a: number; s: number }>(ask.cursor, (k): k is { a: number; s: number } => isWhole(k.a) && isWhole(k.s))
  const attempt = wholeAttempts(events, nodeId)[a - 1]
  // Only a place this list handed out: a line of that attempt's log.
  if (!attempt?.entries.some(l => l.seq === s)) throw new BadCursor(ask.cursor)

  return maskDeep(pageFrom(attempt, s, ask.limit), mask)
}
