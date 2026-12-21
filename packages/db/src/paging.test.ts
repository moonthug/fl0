import type { RunEvent } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import { describe, expect, it, vi } from "vitest"
import { openDb, type Db } from "./client.ts"
import { SqliteEventLog } from "./event-log.ts"
import { FlowVersions } from "./flow-versions.ts"
import { BadCursor } from "./page.ts"
import { WatcherLines } from "./watcher-lines.ts"

const start = (runId: string, flowId = "f"): RunEvent => ({ kind: "run.started", runId, flowId, flowVersion: 1, trigger: {} })

function logWith(count: number, flowOf = (_i: number) => "f") {
  const db = openDb(":memory:")
  const log = new SqliteEventLog(db)
  for (let i = 1; i <= count; i++) log.append(start(`r${i}`, flowOf(i)))

  return { db, log }
}

const ids = (runs: { id: string }[]) => runs.map(r => r.id)

describe("SqliteEventLog.runsPage", () => {
  it("pages the Runs newest first until the last page, which has no next", () => {
    const { log } = logWith(5)

    const first = log.runsPage({}, { limit: 2 })
    expect(ids(first.items)).toEqual(["r5", "r4"])
    const second = log.runsPage({}, { limit: 2, cursor: first.next })
    expect(ids(second.items)).toEqual(["r3", "r2"])
    const last = log.runsPage({}, { limit: 2, cursor: second.next })
    expect(ids(last.items)).toEqual(["r1"])
    expect(last.next).toBeUndefined()
  })

  it("has no next when the last page is exactly full", () => {
    const { log } = logWith(4)

    expect(log.runsPage({}, { limit: 4 }).next).toBeUndefined()
  })

  it("keeps its place while new Runs start", () => {
    const { log } = logWith(4)
    const first = log.runsPage({}, { limit: 2 })
    log.append(start("r5"))
    log.append(start("r6"))

    expect(ids(log.runsPage({}, { limit: 2, cursor: first.next }).items)).toEqual(["r2", "r1"])
  })

  it("pages within a filter", () => {
    const { log } = logWith(6, i => (i % 2 ? "odd" : "even"))
    const first = log.runsPage({ flowId: "odd" }, { limit: 2 })

    expect(ids(first.items)).toEqual(["r5", "r3"])
    expect(ids(log.runsPage({ flowId: "odd" }, { limit: 2, cursor: first.next }).items)).toEqual(["r1"])
  })

  it("filters by status", () => {
    const { log } = logWith(3)
    log.append({ kind: "run.finished", runId: "r2", status: "failed" })

    expect(ids(log.runsPage({ status: ["running"] }, { limit: 10 }).items)).toEqual(["r3", "r1"])
  })

  it("refuses a cursor it didn't hand out", () => {
    const { log } = logWith(1)

    expect(() => log.runsPage({}, { limit: 2, cursor: "nonsense" })).toThrow(BadCursor)
    expect(() => log.runsPage({}, { limit: 2, cursor: Buffer.from(JSON.stringify({ v: 1 })).toString("base64url") })).toThrow(BadCursor)
  })
})

describe("SqliteEventLog.runsSince", () => {
  it("gives only the Runs with events since the token, and the token to look from next", () => {
    const { log } = logWith(3)
    const since = log.sinceNow()
    expect(log.runsSince(since, {}, 10).items).toEqual([])

    log.append({ kind: "run.finished", runId: "r1", status: "succeeded" })
    log.append(start("r4"))
    const changed = log.runsSince(since, {}, 10)
    expect(changed.items.map(r => [r.id, r.status])).toEqual([["r4", "running"], ["r1", "succeeded"]])
    expect(log.runsSince(changed.since, {}, 10).items).toEqual([])
  })

  it("answers reset when more Runs changed than it may send", () => {
    const { log } = logWith(1)
    const since = log.sinceNow()
    for (const id of ["a", "b", "c"]) log.append(start(id))

    expect(log.runsSince(since, {}, 2)).toMatchObject({ items: [], reset: true })
  })
})

// The plan of every statement that reads the runs table, as SQLite would run it.
function plansOf(db: Db, read: () => void): string[] {
  const statements: string[] = []
  const prepare = db.$client.prepare.bind(db.$client)
  const spy = vi.spyOn(db.$client, "prepare").mockImplementation(((source: string) => {
    if (/from "runs"/.test(source) && /limit/.test(source)) statements.push(source)

    return prepare(source)
  }) as typeof db.$client.prepare)
  read()
  spy.mockRestore()

  return statements.map(source => {
    const params = (source.match(/\?/g) ?? []).map(() => 1)

    return db.$client.prepare(`EXPLAIN QUERY PLAN ${source}`).all(...params).map(row => (row as { detail: string }).detail).join("; ")
  })
}

describe("a page query", () => {
  it("reads the Runs down an index, in its order, so it stops at the limit", () => {
    const { db, log } = logWith(50, i => (i % 2 ? "odd" : "even"))
    const first = log.runsPage({}, { limit: 5 })

    for (const ask of [{}, { flowId: "odd" }]) {
      const plans = plansOf(db, () => log.runsPage(ask, { limit: 5, cursor: first.next }))
      expect(plans).toHaveLength(1)
      expect(plans[0]).toMatch(/USING (COVERING )?INDEX runs_(flow_)?started_seq/)
      // A sort would read every matching row before the limit could apply.
      expect(plans[0]).not.toMatch(/TEMP B-TREE/)
    }
  })

  it("finds the Runs still going by the status index, not a scan of the table", () => {
    const { db, log } = logWith(20)
    const plans = plansOf(db, () => log.runsPage({ status: ["running", "waiting"] }, { limit: 5 }))

    expect(plans[0]).toMatch(/USING INDEX runs_status_started_seq/)
    expect(plans[0]).not.toMatch(/SCAN runs(?! USING)/)
  })
})

const flow = (version: number, name = `v${version}`): Flow => ({ id: "demo", version, name, nodes: [], edges: [] }) as unknown as Flow

describe("FlowVersions.page", () => {
  it("pages the history in list order, and keeps its place while versions are saved", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    for (let v = 1; v <= 4; v++) versions.see(flow(v), { source: "canvas" })
    versions.see(flow(4, "edited in place"), { source: "file" })

    const all = versions.list("demo").map(v => [v.version, v.flow.name])
    const first = versions.page("demo", { limit: 2 })
    versions.see(flow(5), { source: "canvas" })
    const second = versions.page("demo", { limit: 2, cursor: first.next })
    const last = versions.page("demo", { limit: 2, cursor: second.next })

    expect([...first.items, ...second.items, ...last.items].map(v => [v.version, v.flow.name])).toEqual(all)
    expect(last.next).toBeUndefined()
  })
})

describe("WatcherLines below", () => {
  it("resumes after a line kept at the same millisecond as others", () => {
    const lines = new WatcherLines(openDb(":memory:"))
    for (const message of ["a", "b", "c"]) lines.append({ at: 1000, level: "info", kind: "watching", message })
    const [first] = lines.list({ limit: 1 })

    expect(lines.list({ below: { at: first!.at, id: first!.id! } }).map(l => l.message)).toEqual(["b", "a"])
  })
})
