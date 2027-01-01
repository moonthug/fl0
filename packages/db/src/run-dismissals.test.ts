import Database from "better-sqlite3"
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
    const log = new SqliteEventLog(db)
    log.append({ kind: "run.started", runId: "old", flowId: "f", flowVersion: 1, trigger: {} })
    log.append({ kind: "run.finished", runId: "old", status: "failed" })
    log.append({ kind: "run.started", runId: "child", flowId: "f", flowVersion: 1, trigger: {}, parent: { runId: "old", nodeId: "sub", index: 0, visit: 0 } })
    log.append({ kind: "run.finished", runId: "child", status: "failed" })
    log.append({ kind: "run.started", runId: "fine", flowId: "f", flowVersion: 1, trigger: {} })
    log.append({ kind: "run.finished", runId: "fine", status: "succeeded" })

    migrate(db, { migrationsFolder: join(meta, "..") })

    const runs = log.runs().map(r => ({ id: r.id, finishedAt: r.finishedAt }))
    expect(new RunDismissals(db).dismissed(runs)).toEqual(new Set(["old"]))
  })
})
