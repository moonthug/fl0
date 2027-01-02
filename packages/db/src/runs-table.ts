import { type AnyColumn, and, asc, eq, gt, gte, inArray, isNotNull, isNull, lte, max, min, or, sql } from "drizzle-orm"
import type { RunEvent } from "@fl0/engine"
import type { Db } from "./client.ts"
import { ASIDE } from "./runs-from-events.ts"
import { runSubject } from "./run-subject.ts"
import { events, runNodes, runs, runsSeen } from "./schema.ts"

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0]

const COSTED = new Set(["node.finished", "node.failed", "node.retrying"])
// run.waiting means only waiting nodes are left, so the wait on a person, or for a time, starts there, and ends only when work goes on; node.log, channel.failed, run.limits and workspace.* don't end it.
const WAITS = new Set(["run.waiting"])
// A node's attempt ends on these; a timed-out human node may take its timeout edges with no node.failed after.
const ENDS_ATTEMPT = new Set([...COSTED, "node.timed-out"])
const RESUMES = new Set(["node.answered", "node.timed-out", "node.started", "node.finished", "node.failed", "node.retrying", "edge.taken", "run.failed-over", "run.finished", "run.retried", "run.resumed"])
const ASIDES = new Set<string>(ASIDE)

export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }

// The usage a node.finished carries once nodes record it (FL0-191 step 1).
function usageOf(event: RunEvent): Tokens | undefined {
  const usage = event.kind === "node.finished" ? (event as { usage?: Partial<Tokens> }).usage : undefined
  return usage && { input: usage.input ?? 0, output: usage.output ?? 0, cacheRead: usage.cacheRead ?? 0, cacheWrite: usage.cacheWrite ?? 0 }
}

const reworks = (event: RunEvent) => event.kind === "edge.taken" && event.edgeId.endsWith("-fail")

// The stats share of one event: waiting time, rework, tokens and the run_nodes row; fillRunStats makes the same from the events.
function keepStats(tx: Tx, event: RunEvent, ms: number) {
  const mine = eq(runs.id, event.runId)
  if (WAITS.has(event.kind)) tx.update(runs).set({ waitingSince: sql`coalesce(${runs.waitingSince}, ${ms})` }).where(mine).run()
  else if (RESUMES.has(event.kind)) tx.update(runs).set({ waitingMs: sql`${runs.waitingMs} + ${ms} - ${runs.waitingSince}`, waitingSince: null }).where(and(mine, isNotNull(runs.waitingSince))).run()
  // A retried Run sat finished until someone retried it; that time wasn't spent on it, so it counts as waiting.
  if (event.kind === "run.retried") {
    const finishedAt = tx.select({ finishedAt: runs.finishedAt }).from(runs).where(mine).get()?.finishedAt
    if (finishedAt) tx.update(runs).set({ waitingMs: sql`${runs.waitingMs} + ${ms - Date.parse(finishedAt)}` }).where(mine).run()
  }
  if (reworks(event)) tx.update(runs).set({ reworked: true }).where(mine).run()
  const usage = usageOf(event)
  if (usage) {
    const add = (column: AnyColumn, n: number) => sql`coalesce(${column}, 0) + ${n}`
    tx.update(runs).set({ tokensInput: add(runs.tokensInput, usage.input), tokensOutput: add(runs.tokensOutput, usage.output), tokensCacheRead: add(runs.tokensCacheRead, usage.cacheRead), tokensCacheWrite: add(runs.tokensCacheWrite, usage.cacheWrite) }).where(mine).run()
  }
  if (!("nodeId" in event)) return
  const listed = sql`WHERE EXISTS (SELECT 1 FROM runs WHERE id = ${event.runId})`
  if (event.kind === "node.started") {
    tx.run(sql`INSERT INTO run_nodes (run_id, node_id, started_at) SELECT ${event.runId}, ${event.nodeId}, ${ms} ${listed} ON CONFLICT (run_id, node_id) DO UPDATE SET started_at = excluded.started_at`)
  } else if (ENDS_ATTEMPT.has(event.kind)) {
    const cost = (event as { costUsd?: number }).costUsd ?? 0
    const failed = event.kind === "node.failed" ? 1 : 0
    tx.run(sql`INSERT INTO run_nodes (run_id, node_id, cost_usd, failures) SELECT ${event.runId}, ${event.nodeId}, ${cost}, ${failed} ${listed}
      ON CONFLICT (run_id, node_id) DO UPDATE SET cost_usd = cost_usd + excluded.cost_usd, failures = failures + excluded.failures, time_ms = time_ms + coalesce(${ms} - started_at, 0), started_at = NULL`)
  }
}

// The runs row's share of one event; events of a Run with no run.started change nothing, as such a Run isn't listed.
function keepRun(tx: Tx, event: RunEvent, seq: number, at: string) {
  const mine = eq(runs.id, event.runId)
  if (event.kind === "run.started") {
    const { runId, flowId, flowVersion, flowHash, trigger, title, parent } = event
    tx.insert(runs).values({ id: runId, startedSeq: seq, flowId, flowVersion, flowHash: flowHash ?? null, subject: runSubject(trigger, title) ?? null, parent: parent ?? null, status: "running", startedAt: at, spentUsd: (event as { costUsd?: number }).costUsd ?? 0 }).onConflictDoNothing().run()
    return
  }
  keepStats(tx, event, Date.parse(at))
  if (event.kind === "run.finished") {
    tx.update(runs).set({ status: event.status, finishedAt: at, pausedUntil: null, reason: event.reason ?? null, overspentUsd: event.overspentUsd ?? null }).where(mine).run()
    return
  }
  // A retried Run is going again until it finishes again (ADR 0015).
  if (event.kind === "run.retried") {
    tx.update(runs).set({ status: "running", finishedAt: null, reason: null, overspentUsd: null }).where(mine).run()
    return
  }
  if (event.kind === "run.limits" && event.budgetUsd !== undefined) tx.update(runs).set({ budgetUsd: event.budgetUsd }).where(mine).run()
  const costUsd = COSTED.has(event.kind) ? (event as { costUsd?: number }).costUsd ?? 0 : undefined
  if (costUsd !== undefined) tx.update(runs).set({ costUsd: sql`coalesce(${runs.costUsd}, 0) + ${costUsd}`, spentUsd: sql`${runs.spentUsd} + ${costUsd}` }).where(mine).run()
  if (ASIDES.has(event.kind)) return
  const status = event.kind === "run.waiting" || event.kind === "node.waiting" ? "waiting" : "running"
  const pausedUntil = event.kind === "run.waiting" ? event.until ?? null : null
  tx.update(runs).set({ status, pausedUntil }).where(and(mine, isNull(runs.finishedAt), sql`(${runs.status} <> ${status} or ${runs.pausedUntil} is not ${pausedUntil})`)).run()
}

const markSeen = (tx: Tx, seq: number) => tx.insert(runsSeen).values({ id: 1, seq }).onConflictDoUpdate({ target: runsSeen.id, set: { seq } }).run()

export const lastEventSeq = (db: Pick<Db, "select">): number => db.select({ seq: max(events.seq) }).from(events).get()?.seq ?? 0

// Brings the runs table up to event upTo: replays the events past its mark, which an fl0 from before ADR 0020 appended without keeping runs, then newest, the event being appended.
export function catchUpRuns(tx: Tx, upTo: number, newest?: { event: RunEvent; at: string }) {
  const seen = tx.select({ seq: runsSeen.seq }).from(runsSeen).where(eq(runsSeen.id, 1)).get()?.seq
  if (seen === undefined) return rebuildRuns(tx)
  if (seen >= upTo) return
  const until = newest ? upTo - 1 : upTo
  const missed = seen < until ? tx.select().from(events).where(and(gt(events.seq, seen), lte(events.seq, until))).orderBy(asc(events.seq)).all() : []
  for (const row of missed) keepRun(tx, row.payload as RunEvent, row.seq, row.at)
  if (newest) keepRun(tx, newest.event, upTo, newest.at)
  markSeen(tx, upTo)
}

// The fill migration 0012 runs, less subject: each Run's row from its events alone.
const FILL_RUNS = `
INSERT OR IGNORE INTO runs (id, started_seq, flow_id, flow_version, flow_hash, parent, status, started_at, finished_at, paused_until, reason, overspent_usd, cost_usd, spent_usd, budget_usd)
SELECT
	s.run_id,
	s.seq,
	json_extract(s.payload, '$.flowId'),
	json_extract(s.payload, '$.flowVersion'),
	json_extract(s.payload, '$.flowHash'),
	json(json_extract(s.payload, '$.parent')),
	coalesce(json_extract(f.payload, '$.status'), CASE WHEN (SELECT l.kind FROM events l WHERE l.run_id = s.run_id AND l.kind NOT IN (${ASIDE.map(k => `'${k}'`).join(", ")}) ORDER BY l.seq DESC LIMIT 1) IN ('run.waiting', 'node.waiting') THEN 'waiting' ELSE 'running' END),
	s.at,
	f.at,
	CASE WHEN f.seq IS NULL THEN (SELECT CASE WHEN l.kind = 'run.waiting' THEN json_extract(l.payload, '$.until') END FROM events l WHERE l.run_id = s.run_id AND l.kind NOT IN (${ASIDE.map(k => `'${k}'`).join(", ")}) ORDER BY l.seq DESC LIMIT 1) END,
	json_extract(f.payload, '$.reason'),
	json_extract(f.payload, '$.overspentUsd'),
	(SELECT sum(coalesce(json_extract(c.payload, '$.costUsd'), 0)) FROM events c WHERE c.run_id = s.run_id AND c.kind IN ('node.finished', 'node.failed', 'node.retrying')),
	(SELECT coalesce(sum(json_extract(c.payload, '$.costUsd')), 0) FROM events c WHERE c.run_id = s.run_id AND c.kind IN ('run.started', 'node.finished', 'node.failed', 'node.retrying')),
	(SELECT json_extract(b.payload, '$.budgetUsd') FROM events b WHERE b.run_id = s.run_id AND b.kind = 'run.limits' AND json_extract(b.payload, '$.budgetUsd') IS NOT NULL ORDER BY b.seq DESC LIMIT 1)
FROM events s
-- A retried Run is going again until it finishes again (ADR 0015).
LEFT JOIN events f ON f.seq = (
	SELECT max(e.seq) FROM events e WHERE e.run_id = s.run_id AND e.kind = 'run.finished'
	AND e.seq > coalesce((SELECT max(r.seq) FROM events r WHERE r.run_id = s.run_id AND r.kind = 'run.retried'), 0)
)
WHERE s.kind = 'run.started'
ORDER BY s.seq`

// Empties the runs table and fills it again from the events, in one transaction: the repair for a table that disagrees with its events (ADR 0020).
export function rebuildRuns(db: Db | Tx) {
  ;(db as Db).transaction(tx => {
    tx.delete(runs).run()
    tx.delete(runNodes).run()
    tx.run(sql.raw(FILL_RUNS))
    fillRunSubjects(tx)
    fillRunStats(tx)
    markSeen(tx, lastEventSeq(tx))
  })
}

// Sets the subject the SQL fill leaves out, as runSubject is TypeScript; after that, only Runs with nothing to name them are looked at again.
export function fillRunSubjects(db: Pick<Db, "select" | "update">) {
  const has = (path: string) => sql`json_extract(${events.payload}, ${`$.${path}`}) is not null`
  const rows = db.select({ id: runs.id, payload: events.payload }).from(runs).innerJoin(events, eq(events.seq, runs.startedSeq))
    .where(and(isNull(runs.subject), or(has("title"), has("trigger.issue"), has("trigger.number"), has("trigger.cron")))).all()
  for (const { id, payload } of rows) {
    const subject = runSubject((payload as { trigger?: unknown }).trigger, (payload as { title?: string }).title)
    if (subject) db.update(runs).set({ subject }).where(eq(runs.id, id)).run()
  }
}

type RunTally = { waitingMs: number; waitingSince?: number; finishedAt?: number; reworked: boolean; tokens?: Tokens; nodes: Map<string, { costUsd: number; timeMs: number; failures: number; startedAt?: number }> }

// What keepStats keeps, from every event at once: one read of the events, then one write per Run and node.
export function fillRunStats(tx: Tx) {
  const tallies = new Map<string, RunTally>()
  const rows = tx.select({ runId: events.runId, payload: events.payload, at: events.at }).from(events).orderBy(asc(events.seq)).all()
  for (const { runId, payload, at } of rows) {
    const event = payload as RunEvent
    if (event.kind === "run.started") {
      if (!tallies.has(runId)) tallies.set(runId, { waitingMs: 0, reworked: false, nodes: new Map() })
      continue
    }
    const run = tallies.get(runId)
    if (!run) continue
    const ms = Date.parse(at)
    if (WAITS.has(event.kind)) run.waitingSince ??= ms
    else if (RESUMES.has(event.kind) && run.waitingSince !== undefined) {
      run.waitingMs += ms - run.waitingSince
      run.waitingSince = undefined
    }
    if (event.kind === "run.finished") run.finishedAt = ms
    if (event.kind === "run.retried" && run.finishedAt !== undefined) {
      run.waitingMs += ms - run.finishedAt
      run.finishedAt = undefined
    }
    if (reworks(event)) run.reworked = true
    const usage = usageOf(event)
    if (usage) {
      const was = run.tokens ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      run.tokens = { input: was.input + usage.input, output: was.output + usage.output, cacheRead: was.cacheRead + usage.cacheRead, cacheWrite: was.cacheWrite + usage.cacheWrite }
    }
    if (!("nodeId" in event) || !(event.kind === "node.started" || ENDS_ATTEMPT.has(event.kind))) continue
    let node = run.nodes.get(event.nodeId)
    if (!node) run.nodes.set(event.nodeId, node = { costUsd: 0, timeMs: 0, failures: 0 })
    if (event.kind === "node.started") node.startedAt = ms
    else {
      node.costUsd += (event as { costUsd?: number }).costUsd ?? 0
      if (event.kind === "node.failed") node.failures++
      if (node.startedAt !== undefined) node.timeMs += ms - node.startedAt
      node.startedAt = undefined
    }
  }
  for (const [id, run] of tallies) {
    const { tokens } = run
    tx.update(runs).set({
      waitingMs: run.waitingMs, waitingSince: run.waitingSince ?? null, reworked: run.reworked,
      tokensInput: tokens?.input ?? null, tokensOutput: tokens?.output ?? null, tokensCacheRead: tokens?.cacheRead ?? null, tokensCacheWrite: tokens?.cacheWrite ?? null,
    }).where(eq(runs.id, id)).run()
    for (const [nodeId, n] of run.nodes) tx.insert(runNodes).values({ runId: id, nodeId, costUsd: n.costUsd, timeMs: n.timeMs, failures: n.failures, startedAt: n.startedAt ?? null }).run()
  }
}

export type RunStatsRow = {
  id: string
  flowId: string
  flowVersion: number
  status: string
  startedAt: string
  finishedAt?: string
  reason?: string
  costUsd: number
  waitingMs: number
  reworked: boolean
  tokens?: Tokens
  // What counts against the budget, and the budget the latest run.limits set.
  spentUsd?: number
  budgetUsd?: number
}

export type RunNodeRow = { runId: string; nodeId: string; costUsd: number; timeMs: number; failures: number }

// The runs rows, and their run_nodes rows, of Runs started since a time, and each Flow's last start: three queries, no read of events.
export function runStatsRows(db: Pick<Db, "select">, { since }: { since?: string } = {}): { runs: RunStatsRow[]; nodes: RunNodeRow[]; lastRuns: { flowId: string; at: string }[]; versionStarts: { flowId: string; version: number; at: string }[] } {
  const rows = db.select({
    id: runs.id, flowId: runs.flowId, flowVersion: runs.flowVersion, status: runs.status, startedAt: runs.startedAt, finishedAt: runs.finishedAt, reason: runs.reason,
    costUsd: runs.costUsd, waitingMs: runs.waitingMs, reworked: runs.reworked, spentUsd: runs.spentUsd, budgetUsd: runs.budgetUsd,
    tokensInput: runs.tokensInput, tokensOutput: runs.tokensOutput, tokensCacheRead: runs.tokensCacheRead, tokensCacheWrite: runs.tokensCacheWrite,
  }).from(runs).where(since === undefined ? undefined : gte(runs.startedAt, since)).all()
  const nodeQuery = db.select({ runId: runNodes.runId, nodeId: runNodes.nodeId, costUsd: runNodes.costUsd, timeMs: runNodes.timeMs, failures: runNodes.failures }).from(runNodes)
  const nodes = since === undefined ? nodeQuery.all() : nodeQuery.where(inArray(runNodes.runId, db.select({ id: runs.id }).from(runs).where(gte(runs.startedAt, since)))).all()

  // Each Flow's latest start over all time, whatever the period.
  const lastRuns = db.select({ flowId: runs.flowId, at: max(runs.startedAt) }).from(runs).groupBy(runs.flowId).all().flatMap(l => (l.at ? [{ flowId: l.flowId, at: l.at }] : []))

  // Each version's first start over all time: when it went live, whatever the period.
  const versionStarts = db.select({ flowId: runs.flowId, version: runs.flowVersion, at: min(runs.startedAt) }).from(runs).groupBy(runs.flowId, runs.flowVersion).all()
    .flatMap(v => (v.at ? [{ flowId: v.flowId, version: v.version, at: v.at }] : []))

  return {
    lastRuns,
    versionStarts,
    runs: rows.map(r => ({
      id: r.id, flowId: r.flowId, flowVersion: r.flowVersion, status: r.status, startedAt: r.startedAt,
      ...(r.finishedAt && { finishedAt: r.finishedAt }),
      ...(r.reason && { reason: r.reason }),
      costUsd: r.costUsd ?? 0, waitingMs: r.waitingMs, reworked: r.reworked, spentUsd: r.spentUsd,
      ...(r.budgetUsd !== null && { budgetUsd: r.budgetUsd }),
      ...(r.tokensInput !== null && { tokens: { input: r.tokensInput, output: r.tokensOutput ?? 0, cacheRead: r.tokensCacheRead ?? 0, cacheWrite: r.tokensCacheWrite ?? 0 } }),
    })),
    nodes,
  }
}
