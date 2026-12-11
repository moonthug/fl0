import { and, eq, gt, lt, or } from "drizzle-orm"
import type { Db } from "./client.ts"
import { runLeases } from "./schema.ts"

// One owner per waiting run: a lease its process renews while alive, and the next process takes once it lapses.
export class RunLeases {
  constructor(
    private readonly db: Db,
    readonly owner: string,
    readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  // Takes or renews the lease; false while another owner's lease is live.
  acquire(runId: string): boolean {
    const now = this.now()
    const row = this.db
      .insert(runLeases)
      .values({ runId, owner: this.owner, expiresAt: now + this.ttlMs })
      .onConflictDoUpdate({
        target: runLeases.runId,
        set: { owner: this.owner, expiresAt: now + this.ttlMs },
        setWhere: or(eq(runLeases.owner, this.owner), lt(runLeases.expiresAt, now)),
      })
      .returning({ owner: runLeases.owner })
      .get()

    return row?.owner === this.owner
  }

  release(runId: string) {
    this.db.delete(runLeases).where(and(eq(runLeases.runId, runId), eq(runLeases.owner, this.owner))).run()
  }

  // The owner of a live lease on the run, if any.
  holder(runId: string): string | undefined {
    return this.db.select().from(runLeases).where(and(eq(runLeases.runId, runId), gt(runLeases.expiresAt, this.now() - 1))).get()?.owner
  }

  // Whether the run had a lease that its owner let lapse, as a process that died does.
  lapsed(runId: string): boolean {
    return this.db.select().from(runLeases).where(and(eq(runLeases.runId, runId), lt(runLeases.expiresAt, this.now()))).get() !== undefined
  }
}
