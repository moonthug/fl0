import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import type { HumanAnswer } from "@fl0/graph"
import type { Db } from "./client.ts"
import { runAnswers } from "./schema.ts"

export type PendingAnswer = { nodeId: string; answer: HumanAnswer; wait?: number }

// Rows are JSON; one written before answers could be forms is the raw text.
function parse(text: string): HumanAnswer {
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value === "string") return value
    if (Array.isArray(value) && value.every(v => typeof v === "string")) return value as string[]
    if (typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every(v => typeof v === "string")) return value as Record<string, string>
  } catch {}

  return text
}

// The mailbox between processes (ADR 0006): one posts an answer, the run's lease holder takes it.
export class RunAnswers {
  constructor(private readonly db: Db) {}

  post(runId: string, nodeId: string, answer: HumanAnswer, wait?: number) {
    this.db.insert(runAnswers).values({ runId, nodeId, answer: JSON.stringify(answer), at: new Date().toISOString(), wait }).run()
  }

  // Marks the run's pending answers taken in one transaction, so each is applied once.
  take(runId: string): PendingAnswer[] {
    return this.db.transaction(tx => {
      const rows = tx.select().from(runAnswers).where(and(eq(runAnswers.runId, runId), isNull(runAnswers.takenAt))).orderBy(asc(runAnswers.seq)).all()
      if (rows.length) tx.update(runAnswers).set({ takenAt: new Date().toISOString() }).where(inArray(runAnswers.seq, rows.map(r => r.seq))).run()

      return rows.map(r => ({ nodeId: r.nodeId, answer: parse(r.answer), ...(r.wait !== null && { wait: r.wait }) }))
    })
  }
}
