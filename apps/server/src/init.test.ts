import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openDb, schema } from "@fl0/db"
import { describe, expect, it } from "vitest"
import { initFolder } from "./init.ts"

// A database with one finished Run, as an old fl0 left it.
function oldDb(path: string, id: string) {
  mkdirSync(join(path, ".."), { recursive: true })
  const db = openDb(path)
  db.insert(schema.runs).values({ id, flowId: "f", flowVersion: 1, status: "succeeded", startedAt: "2026-01-01" }).run()
  db.$client.close()
}

// The launcher an old release wrote, pointing the shared ~/.fl0/fl0.db at one repo.
function oldLauncher(home: string, repo: string) {
  mkdirSync(join(home, "bin"), { recursive: true })
  writeFileSync(join(home, "bin/fl0"), `#!/bin/sh\nif [ -z "$configured" ]; then\n  [ -n "$FL0_REPO" ] || FL0_REPO='${repo}'\n  [ -n "$FL0_DB" ] || FL0_DB='${home}/fl0.db'\nfi\n`)
}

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

  it("offers the old shared database in the repo the old launcher pointed it at, and brings it over when asked", () => {
    const home = temp()
    const dir = temp()
    oldDb(join(home, "fl0.db"), "past")
    oldDb(join(dir, ".fl0/fl0.db"), "stale")
    oldLauncher(home, dir)

    expect(initFolder(dir, { home }).offer).toBe(join(home, "fl0.db"))

    const moved = initFolder(dir, { home, move: true })
    expect(moved.moved?.runs).toBe(1)
    expect(openDb(join(dir, ".fl0/fl0.sqlite"), { folder: dir }).select().from(schema.runs).all().map(r => r.id)).toEqual(["past"])
    // Once the folder has its own database there is nothing left to offer.
    expect(initFolder(dir, { home }).offer).toBeUndefined()
  })

  it("offers any other folder its own .fl0/fl0.db, never the shared repo's database", () => {
    const home = temp()
    const [shared, dir] = [temp(), temp()]
    oldDb(join(home, "fl0.db"), "dogfood")
    oldDb(join(dir, ".fl0/fl0.db"), "mine")
    oldLauncher(home, shared)

    expect(initFolder(dir, { home }).offer).toBe(join(dir, ".fl0/fl0.db"))
    initFolder(dir, { home, move: true })
    expect(openDb(join(dir, ".fl0/fl0.sqlite"), { folder: dir }).select().from(schema.runs).all().map(r => r.id)).toEqual(["mine"])
  })

  it("moves nothing and claims nothing in another folder that has no old database of its own", () => {
    const home = temp()
    const [shared, dir] = [temp(), temp()]
    oldDb(join(home, "fl0.db"), "dogfood")
    oldLauncher(home, shared)

    const result = initFolder(dir, { home, move: true })
    expect(result.moved).toBeUndefined()
    expect(result.offer).toBeUndefined()
    expect(existsSync(join(dir, ".fl0/fl0.sqlite"))).toBe(false)
  })

  it("offers the launcher's repo its own .fl0/fl0.db when the shared database is gone", () => {
    const home = temp()
    const dir = temp()
    oldDb(join(dir, ".fl0/fl0.db"), "mine")
    oldLauncher(home, dir)

    expect(initFolder(dir, { home }).offer).toBe(join(dir, ".fl0/fl0.db"))
  })

  it("still offers the old database once a command has made the folder's own, until that has Runs", () => {
    const home = temp()
    const dir = temp()
    oldDb(join(dir, ".fl0/fl0.db"), "mine")
    openDb(join(dir, ".fl0/fl0.sqlite"), { folder: dir }).$client.close()

    expect(initFolder(dir, { home }).offer).toBe(join(dir, ".fl0/fl0.db"))
    expect(initFolder(dir, { home, move: true }).moved?.runs).toBe(1)
    expect(initFolder(dir, { home }).offer).toBeUndefined()
  })

  it("offers nothing from the shared database when no launcher says whose it was", () => {
    const home = temp()
    oldDb(join(home, "fl0.db"), "dogfood")

    expect(initFolder(temp(), { home }).offer).toBeUndefined()
  })
})
