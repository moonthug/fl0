import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openDb, schema } from "@fl0/db"
import { describe, expect, it } from "vitest"
import { initFolder } from "./init.ts"

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "fl0-init-")))

describe("fl0 init", () => {
  it("writes a fl0.yaml and keeps .fl0 out of git, and leaves a fl0.yaml already there alone", () => {
    const dir = temp()
    const result = initFolder(dir, { home: temp() })

    expect(result.created).toEqual(["fl0.yaml", ".fl0/.gitignore"])
    expect(readFileSync(join(dir, "fl0.yaml"), "utf8")).toContain("db: .fl0/fl0.sqlite")
    expect(readFileSync(join(dir, ".fl0/.gitignore"), "utf8")).toContain("*")
    expect(result.offer).toBeUndefined()

    writeFileSync(join(dir, "fl0.yaml"), "flows: flows\n")
    expect(initFolder(dir, { home: temp() }).created).toEqual([])
    expect(readFileSync(join(dir, "fl0.yaml"), "utf8")).toBe("flows: flows\n")
  })

  it("offers to bring over the old shared database, and brings it over when asked", () => {
    const home = temp()
    const old = openDb(join(home, "fl0.db"))
    old.insert(schema.runs).values({ id: "past", flowId: "f", flowVersion: 1, status: "succeeded", startedAt: "2026-01-01" }).run()
    old.$client.close()
    const dir = temp()

    expect(initFolder(dir, { home }).offer).toBe(join(home, "fl0.db"))

    const moved = initFolder(dir, { home, move: true })
    expect(moved.moved?.runs).toBe(1)
    expect(openDb(join(dir, ".fl0/fl0.sqlite"), { folder: dir }).select().from(schema.runs).all().map(r => r.id)).toEqual(["past"])
    // Once the folder has its own database there is nothing left to offer.
    expect(initFolder(dir, { home }).offer).toBeUndefined()
  })
})
