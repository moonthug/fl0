import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, SqliteEventLog, WatcherLines, openDb } from "@fl0/db"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { createApp } from "./app.ts"
import { FlowFolder } from "./flows.ts"
import { PAGE_MAX } from "./paging.ts"

type Listed = { items: { id: string; flowId: string; status: string }[]; next?: string; since?: string; reset?: true }

let log: SqliteEventLog
let lines: WatcherLines
let versions: FlowVersions
let app: ReturnType<typeof createApp>

beforeEach(() => {
  const db = openDb(":memory:")
  log = new SqliteEventLog(db)
  lines = new WatcherLines(db)
  versions = new FlowVersions(db)
  const flows = new FlowFolder(mkdtempSync(join(tmpdir(), "fl0-paging-")), () => [])
  app = createApp({ flows, versions, skills: () => [], runs: { engine: {} as never, log, db, pinning: () => ({ ownRepo: false, unpinned: false }) } })
})

const get = async <T = Listed>(path: string): Promise<T> => (await app.request(path)).json() as Promise<T>
const ids = (page: { items: { id: string }[] }) => page.items.map(r => r.id)
const start = (runId: string, flowId = "demo") => log.append({ kind: "run.started", runId, flowId, flowVersion: 1, trigger: {} })
const startMany = (count: number, flowOf = (_i: number) => "demo") => {
  for (let i = 1; i <= count; i++) start(`r${i}`, flowOf(i))
}

// Every page from path, following next until the last.
async function all(path: string): Promise<string[]> {
  const seen: string[] = []
  let page = await get(path)
  for (;;) {
    seen.push(...ids(page))
    if (!page.next) return seen
    page = await get(`${path}${path.includes("?") ? "&" : "?"}cursor=${page.next}`)
  }
}

describe("GET /api/runs", () => {
  it("answers the newest page with a cursor to the next, and no next on the last", async () => {
    startMany(5)

    const first = await get("/api/runs?limit=2")
    expect(ids(first)).toEqual(["r5", "r4"])
    const second = await get(`/api/runs?limit=2&cursor=${first.next}`)
    expect(ids(second)).toEqual(["r3", "r2"])
    const last = await get(`/api/runs?limit=2&cursor=${second.next}`)
    expect(ids(last)).toEqual(["r1"])
    expect(last.next).toBeUndefined()
  })

  it("keeps its cursor's place while new Runs start", async () => {
    startMany(4)
    const first = await get("/api/runs?limit=2")
    start("r5")
    start("r6")

    expect(ids(await get(`/api/runs?limit=2&cursor=${first.next}`))).toEqual(["r2", "r1"])
  })

  it("pages within a Flow and a status", async () => {
    startMany(7, i => (i % 2 ? "odd" : "even"))
    log.append({ kind: "run.finished", runId: "r5", status: "succeeded" })

    expect(await all("/api/runs?flow=odd&limit=2")).toEqual(["r7", "r5", "r3", "r1"])
    expect(await all("/api/runs?flow=odd&status=running,waiting&limit=2")).toEqual(["r7", "r3", "r1"])
    expect(ids(await get("/api/runs?run=r5"))).toEqual(["r5"])
  })

  it("finds Runs by every word asked for, in their subject, id or Flow", async () => {
    const about = (runId: string, flowId: string, title: string) => log.append({ kind: "run.started", runId, flowId, flowVersion: 1, trigger: { issue: { key: "PROJ-4", title } } })
    about("a1", "ticket", "Fix 100% of it")
    about("a2", "ticket", "Add search")
    start("b1", "nightly")

    expect(ids(await get("/api/runs?q=proj-4+SEARCH"))).toEqual(["a2"])
    expect(ids(await get("/api/runs?q=night"))).toEqual(["b1"])
    expect(ids(await get("/api/runs?q=a1"))).toEqual(["a1"])
    expect(ids(await get(`/api/runs?q=${encodeURIComponent("%")}`))).toEqual(["a1"])
    expect(await all("/api/runs?q=ticket&limit=1")).toEqual(["a2", "a1"])
  })

  it("says when each Run last logged anything, and how often it was retried", async () => {
    startMany(2)
    log.append({ kind: "run.finished", runId: "r1", status: "failed" })
    log.append({ kind: "run.retried", runId: "r1", from: "a", by: "someone" })
    log.append({ kind: "run.finished", runId: "r1", status: "succeeded" })
    const { items } = await get<{ items: { id: string; lastEventAt: string; retries?: number }[] }>("/api/runs")

    expect(items.find(r => r.id === "r1")).toMatchObject({ lastEventAt: log.read("r1").at(-1)!.at, retries: 1 })
    expect(items.find(r => r.id === "r2")).not.toHaveProperty("retries")
  })

  it("keeps to Runs started in the last so many days", async () => {
    start("r1")

    expect(ids(await get("/api/runs?days=1"))).toEqual(["r1"])
    expect(ids(await get("/api/runs?days=nonsense"))).toEqual(["r1"])
  })

  it("sends a default page, and no more than the maximum however many are asked for", async () => {
    startMany(PAGE_MAX + 10)

    expect((await get("/api/runs")).items).toHaveLength(50)
    const asked = await get("/api/runs?limit=100000")
    expect(asked.items).toHaveLength(PAGE_MAX)
    expect(asked.next).toBeDefined()
  })

  it("answers only the Runs with events since its token, newest first, and a token to poll from next", async () => {
    startMany(3)
    const { since } = await get("/api/runs?limit=1")
    expect(await get(`/api/runs?since=${since}`)).toMatchObject({ items: [] })

    log.append({ kind: "run.finished", runId: "r1", status: "failed" })
    start("r4")
    const changed = await get(`/api/runs?since=${since}`)
    expect(changed.items.map(r => [r.id, r.status])).toEqual([["r4", "running"], ["r1", "failed"]])
    expect((await get(`/api/runs?since=${changed.since}`)).items).toEqual([])
  })

  it("answers reset when more Runs changed than a page holds", async () => {
    const { since } = await get("/api/runs")
    startMany(PAGE_MAX + 1)

    expect(await get(`/api/runs?since=${since}`)).toMatchObject({ items: [], reset: true })
  })

  it("refuses a cursor or token it didn't hand out", async () => {
    expect((await app.request("/api/runs?cursor=nonsense")).status).toBe(400)
    expect((await app.request("/api/runs?since=nonsense")).status).toBe(400)
  })
})

describe("GET /api/logs", () => {
  type Logs = { items: ({ kind: "run"; run: { id: string } } | { kind: "watcher"; line: { message: string } })[]; next?: string }
  const names = (page: Logs) => page.items.map(e => (e.kind === "run" ? e.run.id : e.line.message))

  async function allLogs(query: string): Promise<string[]> {
    const seen: string[] = []
    let page = await get<Logs>(`/api/logs?${query}`)
    for (;;) {
      seen.push(...names(page))
      if (!page.next) return seen
      page = await get<Logs>(`/api/logs?${query}&cursor=${page.next}`)
    }
  }

  it("pages Runs and watcher lines together, newest first, to a last page with no next", async () => {
    startMany(3)
    lines.append({ at: Date.now() + 60_000, level: "info", kind: "watching", message: "watching" })

    const first = await get<Logs>("/api/logs?limit=2")
    expect(names(first)).toEqual(["watching", "r3"])
    const last = await get<Logs>(`/api/logs?limit=2&cursor=${first.next}`)
    expect(names(last)).toEqual(["r2", "r1"])
    expect(last.next).toBeUndefined()
  })

  it("keeps its cursor's place while Runs start and lines are kept", async () => {
    startMany(4)
    const first = await get<Logs>("/api/logs?limit=2")
    start("r5")
    lines.append({ at: Date.now() + 60_000, level: "info", kind: "watching", message: "watching" })

    expect(names(await get<Logs>(`/api/logs?limit=2&cursor=${first.next}`))).toEqual(["r2", "r1"])
  })

  it("pages within a filter", async () => {
    startMany(6, i => (i % 2 ? "odd" : "even"))

    expect(await allLogs("flow=even&limit=2")).toEqual(["r6", "r4", "r2"])
  })

  it("sends no more than the maximum however many are asked for", async () => {
    startMany(PAGE_MAX + 5)
    const page = await get<Logs>("/api/logs?limit=100000")

    expect(page.items).toHaveLength(PAGE_MAX)
    expect(page.next).toBeDefined()
  })

  it("refuses a cursor it didn't hand out", async () => {
    expect((await app.request("/api/logs?cursor=nonsense")).status).toBe(400)
  })
})

describe("GET /api/flows/:id/versions", () => {
  type Versions = { items: { version: number; runs: number }[]; next?: string }
  const nodes = [{ type: "trigger", id: "start", label: "Go", source: "manual", x: 0, y: 0 }, { type: "end", id: "done", label: "Done", x: 200, y: 0 }]
  const see = (version: number) => versions.see(Flow.parse({ id: "demo", version, name: `Demo v${version}`, policy: { budgetUsd: 1 }, nodes, edges: [{ id: "start-done", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }] }), { source: "canvas" })
  const numbers = (page: Versions) => page.items.map(v => v.version)

  it("pages the history newest first, with each version's Runs, to a last page with no next", async () => {
    for (let v = 1; v <= 5; v++) see(v)
    log.append({ kind: "run.started", runId: "a", flowId: "demo", flowVersion: 4, trigger: {} })
    log.append({ kind: "run.started", runId: "b", flowId: "demo", flowVersion: 4, trigger: {} })

    const first = await get<Versions>("/api/flows/demo/versions?limit=2")
    expect(first.items.map(v => [v.version, v.runs])).toEqual([[5, 0], [4, 2]])
    const second = await get<Versions>(`/api/flows/demo/versions?limit=2&cursor=${first.next}`)
    expect(numbers(second)).toEqual([3, 2])
    const last = await get<Versions>(`/api/flows/demo/versions?limit=2&cursor=${second.next}`)
    expect(numbers(last)).toEqual([1])
    expect(last.next).toBeUndefined()
  })

  it("keeps its cursor's place while versions are saved", async () => {
    for (let v = 1; v <= 4; v++) see(v)
    const first = await get<Versions>("/api/flows/demo/versions?limit=2")
    see(5)

    expect(numbers(await get<Versions>(`/api/flows/demo/versions?limit=2&cursor=${first.next}`))).toEqual([2, 1])
  })

  it("sends no more than the maximum however many are asked for", async () => {
    for (let v = 1; v <= PAGE_MAX + 1; v++) see(v)

    expect((await get<Versions>("/api/flows/demo/versions?limit=100000")).items).toHaveLength(PAGE_MAX)
  })

  it("refuses a cursor from another list", async () => {
    startMany(2)
    const { next } = await get("/api/runs?limit=1")

    expect((await app.request(`/api/flows/demo/versions?cursor=${next}`)).status).toBe(400)
  })
})
