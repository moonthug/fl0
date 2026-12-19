import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RunLeases, dbOwner, openDb, schema } from "@fl0/db"
import { afterEach, describe, expect, it } from "vitest"
import { MoveRefused, moveDb } from "./move-db.ts"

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
})
