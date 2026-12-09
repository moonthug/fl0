import { asc, eq } from "drizzle-orm"
import { Listeners, type EventLog, type Listener, type RunEvent, type Stamped } from "@fl0/engine"
import type { Db } from "./client.ts"
import { events } from "./schema.ts"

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

  subscribe(runId: string, listener: Listener): () => void {
    return this.listeners.add(runId, listener)
  }
}
