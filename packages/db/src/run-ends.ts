import { and, desc, eq, gt, isNotNull } from "drizzle-orm"
import type { Db } from "./client.ts"
import { runs } from "./schema.ts"

export type RunEnd = { id: string; status: string; finishedAt: string }

// A Flow's ended Runs, newest end first: ordered by end time, as start order can differ (ADR 0034).
export function recentEnds(db: Pick<Db, "select">, flowId: string, { since, limit }: { since?: string; limit: number }): RunEnd[] {
  const where = and(eq(runs.flowId, flowId), isNotNull(runs.finishedAt), since ? gt(runs.finishedAt, since) : undefined)

  return db.select({ id: runs.id, status: runs.status, finishedAt: runs.finishedAt }).from(runs).where(where)
    .orderBy(desc(runs.finishedAt)).limit(limit).all().map(r => ({ id: r.id, status: r.status, finishedAt: r.finishedAt! }))
}
