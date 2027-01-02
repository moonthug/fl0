import { and, desc, eq, inArray, lt, max, notInArray, sql, type SQL } from "drizzle-orm"
import type { RunEvent } from "@fl0/engine"
import type { Db } from "./client.ts"
import type { RunFilter, RunSummary } from "./event-log.ts"
import { runSubject } from "./run-subject.ts"
import { events } from "./schema.ts"

type Started = Extract<RunEvent, { kind: "run.started" }>
type Finished = Extract<RunEvent, { kind: "run.finished" }>

// Events that can come while a Run waits on a person without its work going on, so they leave it waiting.
export const ASIDE: RunEvent["kind"][] = ["node.log", "channel.failed", "run.limits", "workspace.opened", "workspace.removed", "workspace.kept"]

// The Runs list built from the events alone: what the runs table must always equal, and how to rebuild it (ADR 0020).
export function runsFromEvents(db: Db, { flowId, runId, runIds, before }: RunFilter = {}): RunSummary[] {
  if (runIds && !runIds.length) return []
  const where = [
    eq(events.kind, "run.started"),
    flowId !== undefined && sql`json_extract(${events.payload}, '$.flowId') = ${flowId}`,
    runId !== undefined && sql`substr(${events.runId}, 1, ${runId.length}) = ${runId}`,
    runIds !== undefined && inArray(events.runId, runIds),
    before !== undefined && lt(events.at, new Date(before).toISOString()),
  ].filter((w): w is SQL => Boolean(w))
  // Five queries in all, however many runs: their starts, their last finishes, their retries, their costs, and each run's last event.
  const started = db.select().from(events).where(and(...where)).orderBy(desc(events.seq)).all()
  const narrowed = where.length > 1
  if (narrowed && !started.length) return []
  const mine = narrowed ? inArray(events.runId, started.map(r => r.runId)) : undefined
  const retried = new Map(db.select({ runId: events.runId, seq: events.seq }).from(events).where(and(eq(events.kind, "run.retried"), mine)).orderBy(events.seq).all().map(row => [row.runId, row.seq]))
  // A retried Run is going again until it finishes again (ADR 0015).
  const finished = new Map(db.select().from(events).where(and(eq(events.kind, "run.finished"), mine)).orderBy(events.seq).all().filter(row => row.seq > (retried.get(row.runId) ?? 0)).map(row => [row.runId, row]))
  const costs = new Map(db.select({ runId: events.runId, usd: sql<number>`sum(coalesce(json_extract(${events.payload}, '$.costUsd'), 0))` }).from(events)
    .where(and(inArray(events.kind, ["node.finished", "node.failed", "node.retrying"]), mine)).groupBy(events.runId).all().map(row => [row.runId, Number(row.usd)]))
  const lastSeqs = db.select({ seq: max(events.seq) }).from(events).where(and(mine, notInArray(events.kind, ASIDE))).groupBy(events.runId)
  const last = new Map(db.select({ runId: events.runId, kind: events.kind, until: sql<string | null>`json_extract(${events.payload}, '$.until')` }).from(events).where(inArray(events.seq, lastSeqs)).all().map(row => [row.runId, row]))

  return started.map(row => {
    const { runId, flowId, flowVersion, flowHash, trigger, title, parent } = row.payload as Started
    const subject = runSubject(trigger, title)
    const costUsd = costs.get(runId)
    const summary = { id: runId, flowId, flowVersion, ...(flowHash && { flowHash }), startedAt: row.at, ...(costUsd !== undefined && { costUsd }), ...(subject && { subject }), ...(parent && { parent }) }
    const end = finished.get(runId)
    if (end) {
      const { status, overspentUsd, reason } = end.payload as Finished

      return { ...summary, status, finishedAt: end.at, ...(reason && { reason }), ...(overspentUsd !== undefined && { overspentUsd }) }
    }

    const at = last.get(runId)
    const parked = at?.kind === "run.waiting" || at?.kind === "node.waiting"

    return { ...summary, status: parked ? "waiting" : "running", ...(at?.kind === "run.waiting" && at.until && { pausedUntil: at.until }) }
  })
}

// Each Run's spend, as RunState sums it, and the Run budget its latest run.limits set, from the events alone; two queries for every Run.
export function spendingFromEvents(db: Db): Map<string, { spentUsd: number; budgetUsd?: number }> {
  const cost = sql<number>`coalesce(sum(json_extract(${events.payload}, '$.costUsd')), 0)`
  const spent = db
    .select({ runId: events.runId, spentUsd: cost })
    .from(events)
    .where(inArray(events.kind, ["run.started", "node.finished", "node.failed", "node.retrying"]))
    .groupBy(events.runId)
    .all()
  const budget = sql`json_extract(${events.payload}, '$.budgetUsd')`
  const lastLimits = db.select({ seq: max(events.seq) }).from(events).where(and(eq(events.kind, "run.limits"), sql`${budget} is not null`)).groupBy(events.runId)
  const raised = new Map(db.select({ runId: events.runId, budgetUsd: sql<number>`${budget}` }).from(events).where(inArray(events.seq, lastLimits)).all().map(r => [r.runId, r.budgetUsd]))

  return new Map(spent.map(({ runId, spentUsd }) => {
    const budgetUsd = raised.get(runId)
    // Rounded, as sums of floats drift.
    return [runId, { spentUsd: Math.round(spentUsd * 1e6) / 1e6, ...(budgetUsd !== undefined && { budgetUsd }) }]
  }))
}
