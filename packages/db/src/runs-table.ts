import { and, asc, eq, gt, isNull, lte, max, or, sql } from "drizzle-orm"
import type { RunEvent } from "@fl0/engine"
import type { Db } from "./client.ts"
import { runSubject } from "./run-subject.ts"
import { events, runs, runsSeen } from "./schema.ts"

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0]

const COSTED = new Set(["node.finished", "node.failed", "node.retrying"])

// The runs row's share of one event; events of a Run with no run.started change nothing, as such a Run isn't listed.
function keepRun(tx: Tx, event: RunEvent, seq: number, at: string) {
  const mine = eq(runs.id, event.runId)
  if (event.kind === "run.started") {
    const { runId, flowId, flowVersion, flowHash, trigger, parent } = event
    tx.insert(runs).values({ id: runId, startedSeq: seq, flowId, flowVersion, flowHash: flowHash ?? null, subject: runSubject(trigger) ?? null, parent: parent ?? null, status: "running", startedAt: at, spentUsd: (event as { costUsd?: number }).costUsd ?? 0 }).onConflictDoNothing().run()
    return
  }
  if (event.kind === "run.finished") {
    tx.update(runs).set({ status: event.status, finishedAt: at, reason: event.reason ?? null, overspentUsd: event.overspentUsd ?? null }).where(mine).run()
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
  const status = event.kind === "run.waiting" || event.kind === "node.waiting" ? "waiting" : "running"
  tx.update(runs).set({ status }).where(and(mine, isNull(runs.finishedAt), sql`${runs.status} <> ${status}`)).run()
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
INSERT OR IGNORE INTO runs (id, started_seq, flow_id, flow_version, flow_hash, parent, status, started_at, finished_at, reason, overspent_usd, cost_usd, spent_usd, budget_usd)
SELECT
	s.run_id,
	s.seq,
	json_extract(s.payload, '$.flowId'),
	json_extract(s.payload, '$.flowVersion'),
	json_extract(s.payload, '$.flowHash'),
	json(json_extract(s.payload, '$.parent')),
	coalesce(json_extract(f.payload, '$.status'), CASE WHEN (SELECT l.kind FROM events l WHERE l.run_id = s.run_id ORDER BY l.seq DESC LIMIT 1) IN ('run.waiting', 'node.waiting') THEN 'waiting' ELSE 'running' END),
	s.at,
	f.at,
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
    tx.run(sql.raw(FILL_RUNS))
    fillRunSubjects(tx)
    markSeen(tx, lastEventSeq(tx))
  })
}

// Sets the subject the SQL fill leaves out, as runSubject is TypeScript; after that, only Runs whose trigger names nothing are looked at again.
export function fillRunSubjects(db: Pick<Db, "select" | "update">) {
  const trigger = (path: string) => sql`json_extract(${events.payload}, ${`$.trigger.${path}`}) is not null`
  const rows = db.select({ id: runs.id, payload: events.payload }).from(runs).innerJoin(events, eq(events.seq, runs.startedSeq))
    .where(and(isNull(runs.subject), or(trigger("issue"), trigger("number"), trigger("cron")))).all()
  for (const { id, payload } of rows) {
    const subject = runSubject((payload as { trigger?: unknown }).trigger)
    if (subject) db.update(runs).set({ subject }).where(eq(runs.id, id)).run()
  }
}
