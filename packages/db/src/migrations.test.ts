import { readFileSync } from "node:fs"
import { join } from "node:path"
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api"
import { describe, expect, it } from "vitest"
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
