import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { defineAdapter } from "@fl0/adapters"
import { FlowVersions, RunLeases, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, SharedFolder, SubflowExecutor, basicExecutors } from "@fl0/engine"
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
  edges: [{ id: "start-work", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }],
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

// FL0-264's child ran its gates through turbo and vitest; this shell's two children hold the pipes open as they did, and write their PIDs to pids.
const gates = Flow.parse({
  id: "gates",
  name: "Gates",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { type: "trigger", id: "start", label: "Start", source: "manual", x: 0, y: 0 },
    { type: "script", id: "gates", label: "Gates", cmd: ["sh", "-c", "sleep 60 & echo $! >> pids; sleep 60 & echo $! >> pids; echo $$ >> pids; wait"], timeoutSec: 600, x: 200, y: 0 },
  ],
  edges: [{ id: "s-g", from: { node: "start", port: "out" }, to: { node: "gates", port: "in" } }],
})
const ticket = Flow.parse({
  id: "ticket",
  name: "Ticket",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { type: "trigger", id: "start", label: "Start", source: "manual", x: 0, y: 0 },
    { type: "subflow", id: "build", label: "Build", flow: "gates", x: 200, y: 0 },
  ],
  edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }],
})

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe("fl0 stop on a Run with a child Run in a script Node", () => {
  let dir: string
  let dbPath: string
  let log: SqliteEventLog
  let waits: HumanWaits
  let parentId: string
  let done: Promise<void>

  // The parent goes in a process's HumanWaits, as fl0 watch drives it, until its child's gates script is running.
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "fl0-stop-child-"))
    dbPath = join(dir, "fl0.db")
    log = new SqliteEventLog(openDb(dbPath))
    const flows: Record<string, Flow> = { gates, ticket }
    const load = async (id: string) => flows[id]
    let engine: Engine
    const subflow = new SubflowExecutor({ flows: id => flows[id], engine: () => engine, log, drive: runId => waits.drive(runId) })
    engine = new Engine({ log, executors: { ...basicExecutors, subflow }, workspaces: new SharedFolder(dir) })
    waits = processWaits("watch", openDb(dbPath), { engine, log, load })
    parentId = engine.start(ticket, {})
    done = waits.track(parentId, engine.run(parentId, waits.signal(parentId)))
    await vi.waitFor(() => expect(pids()).toHaveLength(3), { timeout: 5_000 })
  })
  afterEach(async () => {
    await waits.close()
    for (const pid of pids()) if (alive(pid)) process.kill(pid, "SIGKILL")
  })

  const pids = () => {
    try {
      return readFileSync(join(dir, "pids"), "utf8").split("\n").filter(Boolean).map(Number)
    } catch {
      return []
    }
  }
  const status = (runId: string) => log.run(runId)?.status
  const childId = () => log.children(parentId)[0]!.runId

  it("stops the parent and its child at once, and kills the child's script", async () => {
    expect(stopRun(openDb(dbPath), log, parentId, "alice")).toMatchObject({ kind: "asked" })
    const asked = Date.now()
    await waits.tick()
    await done

    expect(Date.now() - asked).toBeLessThan(3_000)
    expect(status(parentId)).toBe("stopped")
    expect(status(childId())).toBe("stopped")
    await vi.waitFor(() => expect(pids().filter(alive)).toEqual([]))
  }, 10_000)

  it("reaches the process driving the child, which stops it and kills its script", async () => {
    const owner = new RunLeases(openDb(dbPath), "anyone").holder(parentId)
    expect(status(childId())).toBe("running")

    expect(stopRun(openDb(dbPath), log, childId(), "alice")).toEqual({ kind: "asked", owner })
    const asked = Date.now()
    await waits.tick()
    await done

    expect(Date.now() - asked).toBeLessThan(3_000)
    expect(log.read(childId()).find(e => e.kind === "run.finished")).toMatchObject({ status: "stopped", reason: "stopped by alice" })
    // The parent's subflow Node no longer waits on its child: it fails, as for any child that didn't succeed.
    expect(status(parentId)).toBe("failed")
    await vi.waitFor(() => expect(pids().filter(alive)).toEqual([]))
  }, 10_000)
})

describe("driving a child Run", () => {
  it("refuses a child whose lease another live process holds, and leaves it to that process", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-drive-"))
    const dbPath = join(dir, "fl0.db")
    const log = new SqliteEventLog(openDb(dbPath))
    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const child = engine.start(slow, {})
    new RunLeases(openDb(dbPath), "watch:other").acquire(child)
    const waits = processWaits("watch", openDb(dbPath), { engine, log, load })

    expect(() => waits.drive(child)).toThrow(/held by watch:other/)
    await waits.close()
    expect(new RunLeases(openDb(dbPath), "anyone").holder(child)).toBe("watch:other")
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
    edges: [{ id: "start-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } }],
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
