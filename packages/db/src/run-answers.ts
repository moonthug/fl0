import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import type { Db } from "./client.ts"
import { runAnswers } from "./schema.ts"

export type PendingAnswer = { nodeId: string; answer: string }

// The mailbox between processes (ADR 0006): one posts an answer, the run's lease holder takes it.
export class RunAnswers {
  constructor(private readonly db: Db) {}

  post(runId: string, nodeId: string, answer: string) {
    this.db.insert(runAnswers).values({ runId, nodeId, answer, at: new Date().toISOString() }).run()
  }

  // Marks the run's pending answers taken in one transaction, so each is applied once.
  take(runId: string): PendingAnswer[] {
    return this.db.transaction(tx => {
      const rows = tx.select().from(runAnswers).where(and(eq(runAnswers.runId, runId), isNull(runAnswers.takenAt))).orderBy(asc(runAnswers.seq)).all()
      if (rows.length) tx.update(runAnswers).set({ takenAt: new Date().toISOString() }).where(inArray(runAnswers.seq, rows.map(r => r.seq))).run()

      return rows.map(r => ({ nodeId: r.nodeId, answer: r.answer }))
    })
  }
}
