import Database from "better-sqlite3"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { SqliteEventLog } from "./event-log.ts"
import { RunDismissals } from "./run-dismissals.ts"
import * as schema from "./schema.ts"

describe("RunDismissals", () => {
  it("holds a dismissal while the Run still has the ending it was dismissed at", () => {
    const d = new RunDismissals(openDb(":memory:"))
    d.dismiss("r1", "2027-01-01T00:00:00.000Z", "alex")

    expect(d.dismissed([{ id: "r1", finishedAt: "2027-01-01T00:00:00.000Z" }, { id: "r2", finishedAt: "2027-01-01T00:00:00.000Z" }])).toEqual(new Set(["r1"]))
  })

  it("lets go once the Run was retried and ended again", () => {
    const d = new RunDismissals(openDb(":memory:"))
    d.dismiss("r1", "2027-01-01T00:00:00.000Z", "alex")

    expect(d.dismissed([{ id: "r1", finishedAt: "2027-01-01T01:00:00.000Z" }])).toEqual(new Set())
  })

  it("can be undone", () => {
    const d = new RunDismissals(openDb(":memory:"))
    d.dismiss("r1", "2027-01-01T00:00:00.000Z", "alex")
    d.undo("r1")

    expect(d.dismissed([{ id: "r1", finishedAt: "2027-01-01T00:00:00.000Z" }]).size).toBe(0)
  })
})

describe("the run_dismissals migration", () => {
  it("dismisses every top-level Run that had already failed, so they don't all need someone at once", () => {
    const meta = join(import.meta.dirname, "../migrations/meta")
    const folder = mkdtempSync(join(tmpdir(), "fl0-migrations-"))
    cpSync(join(meta, ".."), folder, { recursive: true })
    const journal = JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8")) as { entries: { idx: number }[] }
    writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.filter(e => e.idx <= 17) }))
    const db = drizzle(new Database(":memory:"), { schema })
    migrate(db, { migrationsFolder: folder })
    // Plain rows, as an fl0 of that time left them: today's log writes columns added since.
    const listed = (seq: number, id: string, status: string, parent?: object) =>
      db.run(sql`INSERT INTO runs (id, started_seq, flow_id, flow_version, parent, status, started_at, finished_at) VALUES (${id}, ${seq}, 'f', 1, ${parent ? JSON.stringify(parent) : null}, ${status}, '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z')`)
    listed(1, "old", "failed")
    listed(2, "child", "failed", { runId: "old", nodeId: "sub", index: 0, visit: 0 })
    listed(3, "fine", "succeeded")

    migrate(db, { migrationsFolder: join(meta, "..") })

    const runs = ["old", "child", "fine"].map(id => ({ id, finishedAt: "2026-01-01T00:01:00.000Z" }))
    expect(new RunDismissals(db).dismissed(runs)).toEqual(new Set(["old"]))
  })
})
