import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import type { Db } from "./client.ts"
import { runChanges } from "./schema.ts"

export type RunChange = { budgetUsd?: number; nodes?: Record<string, { budgetUsd?: number; maxAttempts?: number }>; by: string }

// The limits mailbox between processes (ADR 0006): fl0 limit asks, the run's lease holder takes each change and applies it.
export class RunChanges {
  constructor(private readonly db: Db) {}

  request(runId: string, { budgetUsd, nodes, by }: RunChange) {
    this.db.insert(runChanges).values({ runId, budgetUsd: budgetUsd ?? null, nodes: nodes ?? null, by, at: new Date().toISOString() }).run()
  }

  // Marks every change taken in one transaction, so each is applied once, in the order asked.
  take(runId: string): RunChange[] {
    return this.db.transaction(tx => {
      const rows = tx.select().from(runChanges).where(and(eq(runChanges.runId, runId), isNull(runChanges.takenAt))).orderBy(asc(runChanges.id)).all()
      if (rows.length) tx.update(runChanges).set({ takenAt: new Date().toISOString() }).where(inArray(runChanges.id, rows.map(r => r.id))).run()

      return rows.map(r => ({ ...(r.budgetUsd !== null && { budgetUsd: r.budgetUsd }), ...(r.nodes !== null && { nodes: r.nodes as RunChange["nodes"] }), by: r.by }))
    })
  }
}
