import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RunLeases, dbOwner, openDb, schema } from "@fl0/db"
import { afterEach, describe, expect, it } from "vitest"
import { MoveRefused, moveDb, oldDatabase } from "./move-db.ts"
import { launcherScript } from "./releases.ts"

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "fl0-move-")))
const at = "2026-12-01T00:00:00.000Z"

// The old shared database: a finished Run, one waiting on a question, and what a trigger has fired for.
function seed(path: string) {
  const db = openDb(path)
  db.insert(schema.runs).values([
    { id: "done", flowId: "f", flowVersion: 1, status: "succeeded", startedAt: at, finishedAt: at },
    { id: "asking", flowId: "f", flowVersion: 1, status: "waiting", startedAt: at },
  ]).run()
  db.insert(schema.events).values({ runId: "asking", kind: "node.waiting", nodeId: "ask", payload: { question: "Ship it?" }, at }).run()
  db.insert(schema.runAnswers).values({ runId: "asking", nodeId: "ask", answer: "\"yes\"", at }).run()
  db.insert(schema.triggerSeen).values({ scope: "watch:github", key: "pr-1", seenAt: at }).run()
  db.$client.close()
}

describe("fl0 move-db", () => {
  const children: ChildProcess[] = []
  afterEach(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL")
  })

  it("brings past Runs, a waiting question and trigger memory into the folder's own database, which the folder then owns", () => {
    const from = join(temp(), "fl0.db")
    const folder = temp()
    const to = join(folder, ".fl0/fl0.sqlite")
    seed(from)

    expect(moveDb({ from, to, folder })).toMatchObject({ runs: 2, to })

    const db = openDb(to, { folder })
    expect(db.select().from(schema.runs).all().map(r => [r.id, r.status])).toEqual([["done", "succeeded"], ["asking", "waiting"]])
    expect(db.select().from(schema.events).all()).toMatchObject([{ runId: "asking", kind: "node.waiting", payload: { question: "Ship it?" } }])
    expect(db.select().from(schema.runAnswers).all()).toMatchObject([{ runId: "asking", nodeId: "ask" }])
    expect(db.select().from(schema.triggerSeen).all()).toMatchObject([{ scope: "watch:github", key: "pr-1" }])
    expect(dbOwner(to)).toBe(folder)
    // The source is copied, never moved, so an old release still running reads what it had.
    expect(existsSync(from)).toBe(true)
  })

  it("refuses while another process has the source open, naming it", async () => {
    const from = join(temp(), "fl0.db")
    const folder = temp()
    seed(from)
    const child = spawn("sh", ["-c", `exec 3<"$1"; echo open; exec sleep 30`, "sh", from])
    children.push(child)
    await new Promise(done => child.stdout!.once("data", done))

    expect(() => moveDb({ from, to: join(folder, ".fl0/fl0.sqlite"), folder })).toThrow(MoveRefused)
    expect(() => moveDb({ from, to: join(folder, ".fl0/fl0.sqlite"), folder })).toThrow(String(child.pid))
    expect(existsSync(join(folder, ".fl0/fl0.sqlite"))).toBe(false)
  })

  it("refuses while another process has the folder's own database open, and leaves it there", async () => {
    const from = join(temp(), "fl0.db")
    const folder = temp()
    const to = join(folder, ".fl0/fl0.sqlite")
    seed(from)
    openDb(to, { folder }).$client.close()
    const child = spawn("sh", ["-c", `exec 3<"$1"; echo open; exec sleep 30`, "sh", to])
    children.push(child)
    await new Promise(done => child.stdout!.once("data", done))

    expect(() => moveDb({ from, to, folder })).toThrow(MoveRefused)
    expect(() => moveDb({ from, to, folder, force: true })).toThrow(new RegExp(`${child.pid}.*stop this folder's`))
    expect(openDb(to, { folder }).select().from(schema.runs).all()).toEqual([])
  })

  it("refuses when it can't tell whether a database is in use, unless forced", () => {
    const from = join(temp(), "fl0.db")
    const folder = temp()
    const to = join(folder, ".fl0/fl0.sqlite")
    seed(from)

    expect(() => moveDb({ from, to, folder, lsof: "no-such-lsof" })).toThrow(MoveRefused)
    expect(() => moveDb({ from, to, folder, lsof: "no-such-lsof" })).toThrow(/can't tell whether .* is in use.*--force/)
    expect(existsSync(to)).toBe(false)
    expect(moveDb({ from, to, folder, lsof: "no-such-lsof", force: true }).runs).toBe(2)
  })

  it("claims the folder's own database in place when the folder was copied from the one that owns it", () => {
    const [was, folder] = [temp(), temp()]
    const to = join(folder, ".fl0/fl0.sqlite")
    mkdirSync(join(folder, ".fl0"))
    seed(to)
    openDb(to, { folder: was }).$client.close()

    expect(moveDb({ from: to, to, folder })).toMatchObject({ runs: 2, to, claimed: true })
    expect(dbOwner(to)).toBe(folder)
    expect(openDb(to, { folder }).select().from(schema.runs).all().map(r => r.id)).toEqual(["done", "asking"])
  })

  it("refuses while a watcher or server still holds a live lease in the source", () => {
    const from = join(temp(), "fl0.db")
    const folder = temp()
    seed(from)
    const db = openDb(from)
    new RunLeases(db, "watch:4242").acquire("asking")
    db.$client.close()

    expect(() => moveDb({ from, to: join(folder, ".fl0/fl0.sqlite"), folder })).toThrow(/watch:4242/)
  })

  it("won't cover a database that already has Runs, unless forced, and then keeps the old one aside", () => {
    const from = join(temp(), "fl0.db")
    const folder = temp()
    const to = join(folder, ".fl0/fl0.sqlite")
    seed(from)
    const existing = openDb(to, { folder })
    existing.insert(schema.runs).values({ id: "mine", flowId: "g", flowVersion: 1, status: "succeeded", startedAt: at }).run()
    existing.$client.close()

    expect(() => moveDb({ from, to, folder })).toThrow(/already has 1 Run.*--force/)

    const moved = moveDb({ from, to, folder, force: true, now: () => new Date(at) })
    expect(moved.stale).toBe(`${to}.stale-20261201T000000Z`)
    expect(readdirSync(join(folder, ".fl0")).sort()).toContain("fl0.sqlite.stale-20261201T000000Z")
    expect(openDb(to, { folder }).select().from(schema.runs).all().map(r => r.id)).toEqual(["done", "asking"])
  })

  describe("with no --from", () => {
    const tools = { pnpm: "/bin/pnpm", node: "/bin/node", gh: "/bin/gh" }
    const launcher = (home: string, repo: string) => {
      mkdirSync(join(home, "bin"), { recursive: true })
      writeFileSync(join(home, "bin/fl0"), launcherScript(home, repo, tools))
    }

    it("copies the shared ~/.fl0/fl0.db only into the repo the launcher was written for", () => {
      const [home, repo] = [temp(), temp()]
      seed(join(home, "fl0.db"))
      launcher(home, repo)

      expect(oldDatabase(repo, home)).toEqual({ from: join(home, "fl0.db") })
    })

    // The launcher on disk when the move runs is the one from before ADR 0015: the first release after it still writes that one.
    it("reads the repo out of the launcher as it was written before each fl0 had its own database", () => {
      const [home, repo, other] = [temp(), temp(), temp()]
      const before = readFileSync(join(import.meta.dirname, "launcher-before-adr-0015.fixture.sh"), "utf8")
      seed(join(home, "fl0.db"))
      mkdirSync(join(home, "bin"), { recursive: true })
      writeFileSync(join(home, "bin/fl0"), before.replaceAll("__HOME__", home).replaceAll("__REPO__", repo))

      expect(oldDatabase(repo, home)).toEqual({ from: join(home, "fl0.db") })
      expect(oldDatabase(other, home).reason).toContain(`belonged to the fl0 in ${repo}`)
    })

    it("copies any other folder's own .fl0/fl0.db, and asks for --from when there is none to take", () => {
      const [home, repo, other] = [temp(), temp(), temp()]
      seed(join(home, "fl0.db"))
      launcher(home, repo)

      expect(oldDatabase(other, home).from).toBeUndefined()
      expect(oldDatabase(other, home).reason).toMatch(/--from/)
      seed(join(other, ".fl0/fl0.db"))
      expect(oldDatabase(other, home)).toEqual({ from: join(other, ".fl0/fl0.db") })
    })

    it("asks for --from when no launcher says whose the shared database was", () => {
      const [home, folder] = [temp(), temp()]
      seed(join(home, "fl0.db"))

      expect(oldDatabase(folder, home)).toEqual({ reason: expect.stringMatching(/--from/) })
    })
  })
})
