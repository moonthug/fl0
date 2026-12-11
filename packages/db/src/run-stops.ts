import { and, eq, isNull } from "drizzle-orm"
import type { Db } from "./client.ts"
import { runStops } from "./schema.ts"

// The stop mailbox between processes (ADR 0006): fl0 stop asks, the run's lease holder takes the request and stops the run.
export class RunStops {
  constructor(private readonly db: Db) {}

  request(runId: string, by: string) {
    this.db.insert(runStops).values({ runId, by, at: new Date().toISOString() }).onConflictDoUpdate({ target: runStops.runId, set: { by, at: new Date().toISOString(), takenAt: null } }).run()
  }

  // Marks the request taken in one transaction, so the run is stopped once.
  take(runId: string): { by: string } | undefined {
    return this.db.transaction(tx => {
      const row = tx.select().from(runStops).where(and(eq(runStops.runId, runId), isNull(runStops.takenAt))).get()
      if (row) tx.update(runStops).set({ takenAt: new Date().toISOString() }).where(eq(runStops.runId, runId)).run()

      return row && { by: row.by }
    })
  }
}
