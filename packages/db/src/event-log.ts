import { and, asc, desc, eq, gt, inArray, lt, max, sql, type SQL } from "drizzle-orm"
import { Listeners, type EventLog, type Listener, type RunEvent, type RunParent, type RunStatus, type Stamped } from "@fl0/engine"
import type { Db } from "./client.ts"
import { runSubject } from "./run-subject.ts"
import { events } from "./schema.ts"

export type RunSummary = {
  id: string
  flowId: string
  flowVersion: number
  // The graph the run started on, by hash; Runs from before ADR 0018 have none.
  flowHash?: string
  status: RunStatus | "running" | "waiting"
  startedAt: string
  finishedAt?: string
  // Why the run ended as it did, such as who stopped it.
  reason?: string
  // Set when the run spent past its budget, so the list shows the overrun.
  overspentUsd?: number
  // What every attempt of its Nodes cost, those a retry set aside too.
  costUsd?: number
  // What the run is about, from its trigger: a ticket, a pull request or a schedule.
  subject?: string
  // The Run and subflow node that started this one as a child Run.
  parent?: RunParent
}

// What narrows the Runs listed, in the query, so a filtered page doesn't summarise every Run; runId matches by prefix, runIds exactly.
export type RunFilter = { flowId?: string; runId?: string; runIds?: string[]; before?: number }

type Started = Extract<RunEvent, { kind: "run.started" }>
type Finished = Extract<RunEvent, { kind: "run.finished" }>

export class SqliteEventLog implements EventLog {
  private listeners = new Listeners()
  // The Runs list as of an event; another process appends too, so the newest event says whether it is still right.
  private summaries?: { seq: number; runs: RunSummary[] }

  constructor(private readonly db: Db) {}

  append(event: RunEvent): Stamped {
    const at = new Date().toISOString()
    const { seq } = this.db
      .insert(events)
      .values({ runId: event.runId, kind: event.kind, nodeId: "nodeId" in event ? event.nodeId : null, payload: event, at })
      .returning({ seq: events.seq })
      .get()

    const stamped = { ...event, seq, at }
    this.listeners.notify(stamped)

    return stamped
  }

  read(runId: string): Stamped[] {
    return this.db
      .select()
      .from(events)
      .where(eq(events.runId, runId))
      .orderBy(asc(events.seq))
      .all()
      .map(row => ({ ...(row.payload as RunEvent), seq: row.seq, at: row.at }))
  }

  children(runId: string): Stamped<Started>[] {
    return this.db
      .select()
      .from(events)
      .where(and(eq(events.kind, "run.started"), sql`json_extract(${events.payload}, '$.parent.runId') = ${runId}`))
      .orderBy(asc(events.seq))
      .all()
      .map(row => ({ ...(row.payload as Started), seq: row.seq, at: row.at }))
  }

  // The seq of the last event, 0 when none: where a follower starts.
  lastSeq(): number {
    return this.db.select({ seq: max(events.seq) }).from(events).get()?.seq ?? 0
  }

  // The Runs with events after seq, and the last seq: how a follower in one process sees what another appended.
  touchedSince(seq: number): { runIds: string[]; seq: number } {
    const rows = this.db.select({ runId: events.runId, seq: max(events.seq) }).from(events).where(gt(events.seq, seq)).groupBy(events.runId).all()

    return { runIds: rows.map(r => r.runId), seq: rows.reduce((last, r) => Math.max(last, r.seq ?? 0), seq) }
  }

  // Built from events, since the engine writes nothing else; newest run first. Built again only once an event is added.
  runs(filter: RunFilter = {}): RunSummary[] {
    if (Object.values(filter).some(v => v !== undefined)) return this.summarise(filter)
    const seq = this.db.select({ seq: max(events.seq) }).from(events).get()?.seq ?? 0
    if (this.summaries?.seq !== seq) this.summaries = { seq, runs: this.summarise({}) }

    return this.summaries.runs
  }

  private summarise({ flowId, runId, runIds, before }: RunFilter): RunSummary[] {
    if (runIds && !runIds.length) return []
    const where = [
      eq(events.kind, "run.started"),
      flowId !== undefined && sql`json_extract(${events.payload}, '$.flowId') = ${flowId}`,
      runId !== undefined && sql`substr(${events.runId}, 1, ${runId.length}) = ${runId}`,
      runIds !== undefined && inArray(events.runId, runIds),
      before !== undefined && lt(events.at, new Date(before).toISOString()),
    ].filter((w): w is SQL => Boolean(w))
    // Five queries in all, however many runs: their starts, their last finishes, their retries, their costs, and each run's last event.
    const started = this.db.select().from(events).where(and(...where)).orderBy(desc(events.seq)).all()
    const narrowed = where.length > 1
    if (narrowed && !started.length) return []
    const mine = narrowed ? inArray(events.runId, started.map(r => r.runId)) : undefined
    const retried = new Map(this.db.select({ runId: events.runId, seq: events.seq }).from(events).where(and(eq(events.kind, "run.retried"), mine)).orderBy(events.seq).all().map(row => [row.runId, row.seq]))
    // A retried Run is going again until it finishes again (ADR 0015).
    const finished = new Map(this.db.select().from(events).where(and(eq(events.kind, "run.finished"), mine)).orderBy(events.seq).all().filter(row => row.seq > (retried.get(row.runId) ?? 0)).map(row => [row.runId, row]))
    const costs = new Map(this.db.select({ runId: events.runId, usd: sql<number>`sum(coalesce(json_extract(${events.payload}, '$.costUsd'), 0))` }).from(events)
      .where(and(inArray(events.kind, ["node.finished", "node.failed", "node.retrying"]), mine)).groupBy(events.runId).all().map(row => [row.runId, Number(row.usd)]))
    const lastSeqs = this.db.select({ seq: max(events.seq) }).from(events).where(mine).groupBy(events.runId)
    const last = new Map(this.db.select({ runId: events.runId, kind: events.kind }).from(events).where(inArray(events.seq, lastSeqs)).all().map(row => [row.runId, row.kind]))

    return started.map(row => {
      const { runId, flowId, flowVersion, flowHash, trigger, parent } = row.payload as Started
      const subject = runSubject(trigger)
      const costUsd = costs.get(runId)
      const summary = { id: runId, flowId, flowVersion, ...(flowHash && { flowHash }), startedAt: row.at, ...(costUsd !== undefined && { costUsd }), ...(subject && { subject }), ...(parent && { parent }) }
      const end = finished.get(runId)
      if (end) {
        const { status, overspentUsd, reason } = end.payload as Finished

        return { ...summary, status, finishedAt: end.at, ...(reason && { reason }), ...(overspentUsd !== undefined && { overspentUsd }) }
      }

      const parked = last.get(runId) === "run.waiting" || last.get(runId) === "node.waiting"

      return { ...summary, status: parked ? "waiting" : "running" }
    })
  }

  // Each Run's spend, as RunState sums it, and the Run budget its latest run.limits set; two queries for every Run.
  spending(): Map<string, { spentUsd: number; budgetUsd?: number }> {
    const cost = sql<number>`coalesce(sum(json_extract(${events.payload}, '$.costUsd')), 0)`
    const spent = this.db
      .select({ runId: events.runId, spentUsd: cost })
      .from(events)
      .where(inArray(events.kind, ["run.started", "node.finished", "node.failed", "node.retrying"]))
      .groupBy(events.runId)
      .all()
    const budget = sql`json_extract(${events.payload}, '$.budgetUsd')`
    const lastLimits = this.db.select({ seq: max(events.seq) }).from(events).where(and(eq(events.kind, "run.limits"), sql`${budget} is not null`)).groupBy(events.runId)
    const raised = new Map(this.db.select({ runId: events.runId, budgetUsd: sql<number>`${budget}` }).from(events).where(inArray(events.seq, lastLimits)).all().map(r => [r.runId, r.budgetUsd]))

    return new Map(spent.map(({ runId, spentUsd }) => {
      const budgetUsd = raised.get(runId)
      // Rounded, as sums of floats drift.
      return [runId, { spentUsd: Math.round(spentUsd * 1e6) / 1e6, ...(budgetUsd !== undefined && { budgetUsd }) }]
    }))
  }

  // The Runs with any event of these kinds, such as a failed Node, so a level filter reads only the Runs it may show; runIds bounds the search.
  runsWith(kinds: string[], runIds?: string[]): Set<string> {
    if (runIds && !runIds.length) return new Set()
    const where = and(inArray(events.kind, kinds), runIds ? inArray(events.runId, runIds) : undefined)
    return new Set(this.db.selectDistinct({ runId: events.runId }).from(events).where(where).all().map(r => r.runId))
  }

  subscribe(runId: string, listener: Listener): () => void {
    return this.listeners.add(runId, listener)
  }
}
