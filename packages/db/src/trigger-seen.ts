import { and, eq, inArray, ne } from "drizzle-orm"
import type { Db } from "./client.ts"
import { triggerSeen } from "./schema.ts"

const BASELINE = ""
// SQLite caps the variables in one statement, so long lists go in pieces.
const CHUNK = 500

const chunks = <T>(items: T[]) => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, (i + 1) * CHUNK))

// One trigger's memory, kept in fl0.db: the shape an adapter's trigger is handed as its TriggerMemory.
export class TriggerSeen {
  constructor(private readonly db: Db, private readonly scope: string) {}

  primed(): boolean {
    return this.has(BASELINE)
  }

  has(key: string): boolean {
    return Boolean(this.db.select({ key: triggerSeen.key }).from(triggerSeen).where(and(eq(triggerSeen.scope, this.scope), eq(triggerSeen.key, key))).get())
  }

  add(keys: string[]) {
    const seenAt = new Date().toISOString()
    const rows = [BASELINE, ...keys.filter(key => key !== BASELINE)].map(key => ({ scope: this.scope, key, seenAt }))

    this.db.transaction(tx => {
      for (const part of chunks(rows)) tx.insert(triggerSeen).values(part).onConflictDoNothing().run()
    })
  }

  forget(keys: string[]) {
    const real = keys.filter(key => key !== BASELINE)

    this.db.transaction(tx => {
      for (const part of chunks(real)) tx.delete(triggerSeen).where(and(eq(triggerSeen.scope, this.scope), inArray(triggerSeen.key, part))).run()
    })
  }

  keys(): string[] {
    return this.db.select({ key: triggerSeen.key }).from(triggerSeen)
      .where(and(eq(triggerSeen.scope, this.scope), ne(triggerSeen.key, BASELINE))).all().map(row => row.key)
  }
}
