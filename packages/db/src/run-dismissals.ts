import { eq } from "drizzle-orm"
import type { Db } from "./client.ts"
import { runDismissals } from "./schema.ts"

// Failed Runs taken out of Needs you, kept in the database so a dismissal holds after a reload and in another browser.
export class RunDismissals {
  constructor(private readonly db: Db) {}

  // finishedAt is the Run's ending as it stands; a later ending, after a retry, isn't dismissed.
  dismiss(runId: string, finishedAt: string, by: string): void {
    const row = { finishedAt, by, at: new Date().toISOString() }
    this.db.insert(runDismissals).values({ runId, ...row }).onConflictDoUpdate({ target: runDismissals.runId, set: row }).run()
  }

  undo(runId: string): void {
    this.db.delete(runDismissals).where(eq(runDismissals.runId, runId)).run()
  }

  // Which of these Runs are dismissed as they now end.
  dismissed(runs: readonly { id: string; finishedAt?: string }[]): Set<string> {
    const at = new Map(this.db.select().from(runDismissals).all().map(r => [r.runId, r.finishedAt]))

    return new Set(runs.filter(r => r.finishedAt !== undefined && at.get(r.id) === r.finishedAt).map(r => r.id))
  }
}
