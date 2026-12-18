import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { defineAdapter } from "@fl0/adapters"
import { FlowVersions, RunLeases, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, SharedFolder, basicExecutors } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HumanWaits, processWaits } from "./waiting.ts"
import { stopRun } from "./stop.ts"
import { Watcher, engineRuns, startWatching, stopWatching } from "./watch.ts"

// A run that takes a couple of seconds, so a test can stop it while it goes.
const slow = Flow.parse({
  id: "slow",
  name: "Slow",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { type: "trigger", id: "start", label: "Ready", source: "adapter", adapter: "stub", event: "issue.ready", config: {}, x: 0, y: 0 },
    { type: "script", id: "work", label: "Work", cmd: ["node", "-e", "setTimeout(() => {}, 1500)"], x: 200, y: 0 },
  ],
  edges: [{ id: "start-work", from: "start", to: "work" }],
})
const load = async () => slow

describe("fl0 stop", () => {
  let dir: string
  let dbPath: string
  const closers: (() => Promise<void> | void)[] = []

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-stop-"))
    dbPath = join(dir, "db/fl0.db")
  })
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close()
  })

  const engineOn = () => {
    const log = new SqliteEventLog(openDb(dbPath))

    return { log, engine: new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) }) }
  }
  const status = (log: SqliteEventLog, runId: string) => log.runs().find(r => r.id === runId)
  const finished = (log: SqliteEventLog, runId: string) => log.read(runId).find(e => e.kind === "run.finished")

  it("stops one of two runs going in a watcher, and the other finishes", async () => {
    const { log, engine } = engineOn()
    const waits = processWaits("watch", openDb(dbPath), { engine, log, load, pollMs: 20 })
    const fires: ((payload: unknown) => unknown)[] = []
    const stub = defineAdapter({
      id: "stub",
      connect: async () => {},
      triggers: { "issue.ready": { config: z.object({}), payload: z.unknown(), watch: (_c: unknown, fire: (p: unknown) => unknown) => (fires.push(fire), () => {}) } },
      ops: {},
    })
    const watcher = new Watcher({ flows: [slow], adapters: { stub }, start: engineRuns(engine, waits, new FlowVersions(openDb(dbPath))), print: () => {} })
    await startWatching(watcher, waits)
    closers.push(() => stopWatching(watcher, waits))
    fires.forEach(f => f({ issue: { key: "FL0-1" } }))
    fires.forEach(f => f({ issue: { key: "FL0-2" } }))
    const [a, b] = watcher.running().map(r => r.runId)

    const stopped = stopRun(openDb(dbPath), log, a!, "alice")

    expect(stopped).toMatchObject({ kind: "asked", owner: expect.stringMatching(/^watch:/) })
    await vi.waitFor(() => expect(status(log, a!)?.status).toBe("stopped"))
    expect(finished(log, a!)).toMatchObject({ status: "stopped", reason: "stopped by alice" })
    await vi.waitFor(() => expect(status(log, b!)?.status).toBe("succeeded"), { timeout: 5_000 })
  }, 10_000)

  it("records a run nobody drives as stopped itself", () => {
    const { log, engine } = engineOn()
    const runId = engine.start(slow, {})

    expect(stopRun(openDb(dbPath), log, runId, "alice")).toEqual({ kind: "recorded" })
    expect(finished(log, runId)).toMatchObject({ status: "stopped", reason: "stopped by alice" })
    expect(new RunLeases(openDb(dbPath), "anyone").holder(runId)).toBeUndefined()
  })

  it("refuses a run that has already finished, and one it doesn't know", () => {
    const { log, engine } = engineOn()
    const runId = engine.start(slow, {})
    log.append({ kind: "run.finished", runId, status: "succeeded" })

    expect(stopRun(openDb(dbPath), log, runId, "alice")).toEqual({ kind: "finished", status: "succeeded" })
    expect(stopRun(openDb(dbPath), log, "nope", "alice")).toEqual({ kind: "unknown" })
  })
})

describe("runs whose process died", () => {
  it("records a running run with a lapsed lease as stopped, and leaves one another live process holds", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-dead-"))
    const dbPath = join(dir, "fl0.db")
    const log = new SqliteEventLog(openDb(dbPath))
    // The process that died, and one still live, each started a run on their own engine.
    const gone = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const dead = gone.start(slow, {})
    const held = gone.start(slow, {})
    const ttl = 30_000
    new RunLeases(openDb(dbPath), "watch:gone", ttl, () => Date.now() - ttl - 1).acquire(dead)
    new RunLeases(openDb(dbPath), "watch:live", ttl).acquire(held)

    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const waits = new HumanWaits({ engine, log, load, leases: new RunLeases(openDb(dbPath), "serve:next", ttl) })
    await waits.resume()

    expect(log.read(dead).find(e => e.kind === "run.finished")).toMatchObject({ status: "stopped", reason: "its fl0 process ended without stopping it" })
    expect(new RunLeases(openDb(dbPath), "x").holder(dead)).toBeUndefined()
    expect(log.runs().find(r => r.id === held)?.status).toBe("running")
    await waits.close()
  })

  it("leaves a run another process has only just started, before it takes its lease", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-young-"))
    const dbPath = join(dir, "fl0.db")
    const log = new SqliteEventLog(openDb(dbPath))
    const young = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) }).start(slow, {})

    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const waits = new HumanWaits({ engine, log, load, leases: new RunLeases(openDb(dbPath), "serve:next") })
    await waits.resume()

    expect(log.runs().find(r => r.id === young)?.status).toBe("running")
    expect(new RunLeases(openDb(dbPath), "x").holder(young)).toBeUndefined()
    await waits.close()
  })

  it("records a run with no lease at all as stopped once it is older than a lease", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-old-"))
    const dbPath = join(dir, "fl0.db")
    const log = new SqliteEventLog(openDb(dbPath))
    const old = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) }).start(slow, {})

    const ttl = 30_000
    const later = () => Date.now() + ttl + 1
    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const waits = new HumanWaits({ engine, log, load, now: later, leases: new RunLeases(openDb(dbPath), "serve:next", ttl, later) })
    await waits.resume()

    expect(log.read(old).find(e => e.kind === "run.finished")).toMatchObject({ status: "stopped", reason: "its fl0 process ended without stopping it" })
    await waits.close()
  })
})

describe("fl0 run's waits", () => {
  const ask = Flow.parse({
    id: "ask",
    name: "Ask",
    version: 1,
    policy: { budgetUsd: 1 },
    nodes: [
      { type: "trigger", id: "start", label: "Go", source: "manual", x: 0, y: 0 },
      { type: "human", id: "ask", label: "Ask", channel: "ui", question: "Ship it?", timeoutMin: 30, x: 200, y: 0 },
    ],
    edges: [{ id: "start-ask", from: "start", to: "ask" }],
  })

  it("look after its own run only: others' waiting and dead runs are left to fl0 serve and fl0 watch", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-run-own-"))
    const dbPath = join(dir, "fl0.db")
    const log = new SqliteEventLog(openDb(dbPath))
    const other = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    // A run waiting on a person whose deadline has passed, and a running run whose process died; nobody holds either.
    const waiting = other.start(ask, {})
    await other.run(waiting)
    const dead = other.start(slow, {})
    const ttl = 30_000
    const later = () => Date.now() + 60 * 60_000
    new RunLeases(openDb(dbPath), "watch:gone", ttl, () => Date.now() - ttl - 1).acquire(dead)

    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const waits = processWaits("run", openDb(dbPath), { engine, log, load: async id => (id === "ask" ? ask : slow), now: later })
    const own = engine.start(slow, {})
    const done = waits.track(own, engine.run(own, waits.signal(own)))
    await waits.tick()

    expect(log.runs().find(r => r.id === waiting)?.status).toBe("waiting")
    expect(log.runs().find(r => r.id === dead)?.status).toBe("running")
    expect(new RunLeases(openDb(dbPath), "x").holder(waiting)).toBeUndefined()
    expect(new RunLeases(openDb(dbPath), "x").holder(own)).toMatch(/^run:/)
    await done
    await waits.close("fl0 run stopped")
    expect(log.runs().find(r => r.id === waiting)?.status).toBe("waiting")
  })
})
