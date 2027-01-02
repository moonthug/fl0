import { asc, and, desc, eq, gt, inArray, lt, max, or, sql } from "drizzle-orm"
import type { SQLiteColumn } from "drizzle-orm/sqlite-core"
import type { Db } from "./client.ts"
import { watcherLines } from "./schema.ts"

export type WatcherLevel = "info" | "warn" | "error"
export type WatcherKind = "start" | "stop" | "watching" | "poll-failed" | "start-failed" | "run-failed" | "queue-skip" | "waiting" | "started" | "switched-off" | "usage-limit"

export type WatcherLine = {
  id?: number
  at: number
  level: WatcherLevel
  kind: WatcherKind
  flowId?: string
  trigger?: string
  ticket?: string
  runId?: string
  reason?: string
  message: string
}

// q is a case-insensitive search of the message, ticket, Flow and trigger; runId matches by prefix, as RunFilter's does.
// below is where a page ended, by time and then id, so lines kept at the same millisecond are neither lost nor repeated.
export type WatcherLineFilter = { flowId?: string; runId?: string; levels?: WatcherLevel[]; q?: string; before?: number; after?: number; afterId?: number; below?: { at: number; id: number }; limit?: number }

// The text taken as it stands: % and _ in a search mean themselves, not LIKE's wildcards.
export const contains = (text: string) => `%${text.toLowerCase().replace(/[\\%_]/g, c => `\\${c}`)}%`

// The watcher's own lines in fl0.db; a line with a reason is kept once, so a restart doesn't repeat a skip.
export class WatcherLines {
  constructor(private readonly db: Db) {}

  // False when a line with the same reason is already kept for its Flow, trigger and ticket; any of the three may be missing.
  append(line: WatcherLine): boolean {
    const { id: _, ...row } = line

    return this.db.transaction(tx => {
      if (row.reason) {
        const same = (column: SQLiteColumn, value: string | undefined) => sql`${column} is ${value ?? null}`
        const kept = tx.select({ id: watcherLines.id }).from(watcherLines)
          .where(and(eq(watcherLines.reason, row.reason), same(watcherLines.flowId, row.flowId), same(watcherLines.trigger, row.trigger), same(watcherLines.ticket, row.ticket))).get()
        if (kept) return false
      }

      return tx.insert(watcherLines).values(row).onConflictDoNothing().returning({ id: watcherLines.id }).all().length > 0
    })
  }

  // The id of the last line kept, 0 when none: where a follower starts.
  lastId(): number {
    return this.db.select({ id: max(watcherLines.id) }).from(watcherLines).get()?.id ?? 0
  }

  list({ flowId, runId, levels, q, before, after, afterId, below, limit = 200 }: WatcherLineFilter): WatcherLine[] {
    const like = q ? contains(q) : undefined
    const where = and(
      flowId ? eq(watcherLines.flowId, flowId) : undefined,
      runId ? sql`substr(${watcherLines.runId}, 1, ${runId.length}) = ${runId}` : undefined,
      levels?.length ? inArray(watcherLines.level, levels) : undefined,
      before !== undefined ? lt(watcherLines.at, before) : undefined,
      after !== undefined ? gt(watcherLines.at, after) : undefined,
      afterId !== undefined ? gt(watcherLines.id, afterId) : undefined,
      below ? sql`(${watcherLines.at}, ${watcherLines.id}) < (${below.at}, ${below.id})` : undefined,
      like ? or(...[watcherLines.message, watcherLines.ticket, watcherLines.flowId, watcherLines.trigger].map(column => sql`lower(${column}) like ${like} escape '\\'`)) : undefined,
    )

    return this.db.select().from(watcherLines).where(where)// A follower takes the oldest new lines first, so a batch cut at the limit leaves the rest for its next look.
      .orderBy(...(afterId !== undefined ? [asc(watcherLines.id)] : [desc(watcherLines.at), desc(watcherLines.id)])).limit(limit).all()
      .map(row => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null)) as WatcherLine)
  }
}
