import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api"
import { describe, expect, it } from "vitest"
import { fillRunSubjects } from "./runs-table.ts"
import { SqliteEventLog } from "./event-log.ts"
import { runsFromEvents, spendingFromEvents } from "./runs-from-events.ts"
import * as schema from "./schema.ts"

const meta = join(import.meta.dirname, "../migrations/meta")

type Journal = { entries: { idx: number; tag: string }[] }

// The snapshot drizzle-kit wrote with the newest migration: what the migrations add up to.
function newestSnapshot() {
  const { entries } = JSON.parse(readFileSync(join(meta, "_journal.json"), "utf8")) as Journal
  const newest = entries.reduce((a, b) => (b.idx > a.idx ? b : a))

  return JSON.parse(readFileSync(join(meta, `${newest.tag.slice(0, 4)}_snapshot.json`), "utf8"))
}

// The SQL that would take `from` to today's schema.ts; none when a migration already covers it.
async function missingMigration(from: unknown, tables: Record<string, unknown> = schema): Promise<string[]> {
  return generateSQLiteMigration(from as never, await generateSQLiteDrizzleJson(tables))
}

const HOW = "packages/db/src/schema.ts has changed without a migration. Run: pnpm --filter @fl0/db db:generate --name <what_it_adds>"

describe("the database migrations", () => {
  it("cover every change to schema.ts", async () => {
    const missing = await missingMigration(newestSnapshot())

    expect(missing, `${HOW}\nIt would hold:\n${missing.join("\n")}`).toEqual([])
  })

  it("would notice a column added without one", async () => {
    const snapshot = newestSnapshot()
    delete snapshot.tables.flows.columns.saved_at

    expect((await missingMigration(snapshot)).join("\n")).toMatch(/saved_at/)
  })
})

// The migrations folder as it stood at migration `last`, so a test can build a database from before a change.
function migrationsUpTo(last: number): string {
  const folder = mkdtempSync(join(tmpdir(), "fl0-migrations-"))
  cpSync(join(meta, ".."), folder, { recursive: true })
  const journal = JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8")) as Journal
  writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.filter(e => e.idx <= last) }))

  return folder
}

describe("the runs_summary migration", () => {
  it("fills the Runs list from the events of a database that had none, as the events alone list it", () => {
    const db = drizzle(new Database(":memory:"), { schema })
    migrate(db, { migrationsFolder: migrationsUpTo(11) })
    let at = 0
    const event = (e: { kind: string; runId: string; [k: string]: unknown }) =>
      db.insert(schema.events).values({ runId: e.runId, kind: e.kind, nodeId: (e.nodeId as string) ?? null, payload: e, at: new Date(Date.UTC(2026, 0, 1, 0, 0, at++)).toISOString() }).run()
    const start = (runId: string, trigger: unknown = {}, extra = {}) => event({ kind: "run.started", runId, flowId: "f", flowVersion: 1, trigger, ...extra })
    start("done", { issue: { key: "PROJ-2", title: "A   ticket" } }, { flowHash: "h1" })
    event({ kind: "node.finished", runId: "done", nodeId: "a", output: {}, costUsd: 0.5 })
    event({ kind: "run.finished", runId: "done", status: "succeeded", reason: "all green" })
    start("parked", { number: 9, head: "fl0/y" })
    event({ kind: "node.waiting", runId: "parked", nodeId: "h", until: "2030-01-01T00:00:00Z" })
    start("again", { cron: "0 * * * *" })
    event({ kind: "run.finished", runId: "again", status: "failed" })
    event({ kind: "run.retried", runId: "again", from: "a", by: "sam" })
    event({ kind: "run.limits", runId: "again", budgetUsd: 3, by: "sam" })
    event({ kind: "run.limits", runId: "again", nodes: { a: { maxAttempts: 4 } }, by: "sam" })
    event({ kind: "node.retrying", runId: "again", nodeId: "a", attempt: 1, cause: "script", delaySec: 0, reason: "red", costUsd: 0.25 })
    start("refinished")
    event({ kind: "run.finished", runId: "refinished", status: "failed" })
    event({ kind: "run.retried", runId: "refinished", from: "a", by: "sam" })
    event({ kind: "node.failed", runId: "refinished", nodeId: "a", reason: "x", cause: "error" })
    event({ kind: "run.finished", runId: "refinished", status: "succeeded", overspentUsd: 2 })
    start("child", {}, { parent: { runId: "done", nodeId: "sub", index: 0, visit: 0 }, flowId: "g" })
    event({ kind: "run.waiting", runId: "child", nodeIds: ["h"] })
    event({ kind: "node.answered", runId: "child", nodeId: "h", answer: "yes" })

    migrate(db, { migrationsFolder: join(meta, "..") })
    fillRunSubjects(db)
    const log = new SqliteEventLog(db)

    expect(log.runs()).toEqual(runsFromEvents(db))
    expect(log.runs().map(r => [r.id, r.status, r.subject])).toEqual([
      ["child", "running", undefined], ["refinished", "succeeded", undefined], ["again", "running", "cron 0 * * * *"], ["parked", "waiting", "#9 fl0/y"], ["done", "succeeded", "PROJ-2 A ticket"],
    ])
    expect(log.spending()).toEqual(spendingFromEvents(db))
    expect(log.spending().get("again")).toEqual({ spentUsd: 0.25, budgetUsd: 3 })
    expect(log.runs({ flowId: "g" })).toEqual(runsFromEvents(db, { flowId: "g" }))
  })
})

describe("the run_stats migration", () => {
  it("fills waiting time, rework and node figures for Runs the runs table already listed", () => {
    const db = drizzle(new Database(":memory:"), { schema })
    migrate(db, { migrationsFolder: migrationsUpTo(11) })
    // Events as an fl0 from before this migration left them; 0012 lists their Run.
    const at = (min: number, e: { kind: string; runId: string; [k: string]: unknown }) =>
      db.insert(schema.events).values({ runId: e.runId, kind: e.kind, nodeId: (e.nodeId as string) ?? null, payload: e, at: new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString() }).run()
    at(0, { kind: "run.started", runId: "r", flowId: "f", flowVersion: 1, trigger: {} })
    at(1, { kind: "node.started", runId: "r", nodeId: "n" })
    at(4, { kind: "node.failed", runId: "r", nodeId: "n", reason: "x", cause: "error", costUsd: 0.5 })
    at(4, { kind: "edge.taken", runId: "r", edgeId: "n-fail", traversal: 1 })
    at(5, { kind: "run.waiting", runId: "r", nodeIds: ["h"] })
    at(9, { kind: "run.finished", runId: "r", status: "stopped" })
    migrate(db, { migrationsFolder: migrationsUpTo(12) })

    migrate(db, { migrationsFolder: join(meta, "..") })
    expect(new SqliteEventLog(db).stats()).toEqual({
      runs: [expect.objectContaining({ id: "r", waitingMs: 4 * 60_000, reworked: true, costUsd: 0.5 })],
      nodes: [{ runId: "r", nodeId: "n", costUsd: 0.5, timeMs: 3 * 60_000, failures: 1 }],
      lastRuns: [{ flowId: "f", at: "2026-01-01T00:00:00.000Z" }],
      versionStarts: [{ flowId: "f", version: 1, at: "2026-01-01T00:00:00.000Z" }],
    })
  })
})
