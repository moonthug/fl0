import { and, asc, desc, eq, inArray, max, sql } from "drizzle-orm"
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
  // What the run is about, from its trigger: a ticket, a pull request or a schedule.
  subject?: string
  // The Run and subflow node that started this one as a child Run.
  parent?: RunParent
}

type Started = Extract<RunEvent, { kind: "run.started" }>
type Finished = Extract<RunEvent, { kind: "run.finished" }>

export class SqliteEventLog implements EventLog {
  private listeners = new Listeners()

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

  // Built from events, since the engine writes nothing else; newest run first.
  runs(): RunSummary[] {
    // Three queries in all, however many runs: their starts, their finishes, and each run's last event.
    const started = this.db.select().from(events).where(eq(events.kind, "run.started")).orderBy(desc(events.seq)).all()
    const finished = new Map(this.db.select().from(events).where(eq(events.kind, "run.finished")).all().map(row => [row.runId, row]))
    const lastSeqs = this.db.select({ seq: max(events.seq) }).from(events).groupBy(events.runId)
    const last = new Map(this.db.select({ runId: events.runId, kind: events.kind }).from(events).where(inArray(events.seq, lastSeqs)).all().map(row => [row.runId, row.kind]))

    return started.map(row => {
      const { runId, flowId, flowVersion, flowHash, trigger, parent } = row.payload as Started
      const subject = runSubject(trigger)
      const summary = { id: runId, flowId, flowVersion, ...(flowHash && { flowHash }), startedAt: row.at, ...(subject && { subject }), ...(parent && { parent }) }
      const end = finished.get(runId)
      if (end) {
        const { status, overspentUsd, reason } = end.payload as Finished

        return { ...summary, status, finishedAt: end.at, ...(reason && { reason }), ...(overspentUsd !== undefined && { overspentUsd }) }
      }

      const parked = last.get(runId) === "run.waiting" || last.get(runId) === "node.waiting"

      return { ...summary, status: parked ? "waiting" : "running" }
    })
  }

  subscribe(runId: string, listener: Listener): () => void {
    return this.listeners.add(runId, listener)
  }
}
