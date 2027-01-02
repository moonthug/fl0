import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, SharedFolder, SubflowExecutor, basicExecutors, type Executor } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { afterEach, describe, expect, it, vi } from "vitest"
import { limitOn, providersOf } from "./usage-limits.ts"
import { processWaits } from "./waiting.ts"
import { Watcher, engineRuns, startWatching, stopWatching } from "./watch.ts"

const at = { x: 0, y: 0 }
const edge = (from: string, to: string) => ({ id: `${from}-${to}`, from: { node: from, port: "out" }, to: { node: to, port: "in" } })
const flowOf = (id: string, nodes: object[], edges: object[] = []) =>
  Flow.parse({ id, name: id, version: 1, policy: { budgetUsd: 5 }, nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, ...nodes], edges })
const agent = (id: string, more: object = {}) => ({ id, type: "agent", label: id, prompt: "go", output: { type: "object" }, ...at, ...more })
const sub = (flow: string) => ({ id: "sub", type: "subflow", label: "Sub", flow, ...at })

const LOADED = { timeout: 15_000 }
const HOUR = 3_600_000

describe("limitOn", () => {
  const read = (...flows: Flow[]) => (id: string) => flows.find(f => f.id === id)

  it("finds the providers a Flow's agents use, its subflows' too, even ones that run each other", () => {
    const child = flowOf("child", [agent("b", { provider: "chatgpt" }), sub("parent")])
    const parent = flowOf("parent", [agent("a"), sub("child")])

    expect([...providersOf(parent, read(parent, child))].sort()).toEqual(["chatgpt", "claude"])
    expect([...providersOf(flowOf("plain", [{ id: "s", type: "script", label: "S", cmd: ["true"], ...at }]), read())]).toEqual([])
  })

  it("gives the longest limit among them, and none for a Flow that uses no limited provider", () => {
    const both = flowOf("both", [agent("a"), agent("b", { provider: "chatgpt" })])
    const limits = new Map([["claude", 10], ["chatgpt", 20]])

    expect(limitOn(both, limits, read())).toEqual({ provider: "chatgpt", until: 20 })
    expect(limitOn(flowOf("gpt", [agent("b", { provider: "chatgpt" })]), new Map([["claude", 10]]), read())).toBeUndefined()
  })
})

describe("SqliteEventLog.usageLimits", () => {
  it("gives each provider's limit still in force, leaving out one model's alone and ones already reset", () => {
    const log = new SqliteEventLog(openDb(":memory:"), () => new Date("2026-12-30T10:00:00Z"))
    const hit = (provider: "claude" | "chatgpt", until: string, more: object = {}) => log.append({ kind: "node.retrying", runId: "r", nodeId: "n", attempt: 1, cause: "agent:usage_limit", delaySec: 1, reason: "limit", provider, until, ...more })
    hit("chatgpt", "2026-12-30T09:00:00.000Z")
    hit("claude", "2026-12-30T12:00:00.000Z")
    hit("claude", "2026-12-30T14:30:00.000Z")
    hit("claude", "2027-01-05T10:00:00.000Z", { oneModel: true })
    log.append({ kind: "node.retrying", runId: "r", nodeId: "n", attempt: 1, cause: "agent", delaySec: 5, reason: "crashed" })

    expect([...log.usageLimits()]).toEqual([["claude", Date.parse("2026-12-30T14:30:00Z")]])
  })
})

describe("fl0 watch with a Run waiting for a usage limit's reset", () => {
  const closers: (() => Promise<void>)[] = []
  afterEach(async () => { for (const close of closers.splice(0).reverse()) await close() })

  const child = flowOf("child", [agent("build")], [edge("start", "build")])
  const alone = flowOf("alone", [agent("build")], [edge("start", "build")])
  const parent = flowOf("parent", [sub("child")], [edge("start", "sub")])
  const flows = [child, alone, parent]

  // One fl0 watch on the folder; its agents meet the limit while the clock is before the reset.
  function watchOn(dir: string, clock: { now: number }, reset: number) {
    const db = openDb(join(dir, "fl0.db"))
    const log = new SqliteEventLog(db)
    const sessions: (string | undefined)[] = []
    const executor: Executor<"agent"> = {
      run: async (_node, ctx) => {
        sessions.push(ctx.resumeSession)

        return clock.now < reset
          ? { kind: "failed", reason: "agent stopped: You've hit your limit", cause: "agent:usage_limit", sessionId: "s1", resetsAt: new Date(reset) }
          : { kind: "finished", output: {} }
      },
    }
    let waits: ReturnType<typeof processWaits>
    const subflow = new SubflowExecutor({ flows: id => flows.find(f => f.id === id), engine: () => engine, log, drive: id => waits.drive(id) })
    // Hours pass as soon as the clock is moved on.
    const sleep = async (_ms: number, signal: AbortSignal) => {
      const was = clock.now
      while (clock.now === was && !signal.aborted) await new Promise(resolve => setTimeout(resolve, 5))
    }
    const engine: Engine = new Engine({ log, executors: { ...basicExecutors, agent: executor, subflow }, workspaces: new SharedFolder(dir), sleep, now: () => clock.now })
    waits = processWaits("watch", db, { engine, log, load: async id => flows.find(f => f.id === id), pollMs: 20 })
    const versions = new FlowVersions(db)
    const watcher = new Watcher({ flows: [], adapters: {}, start: engineRuns(engine, waits, versions), print: () => {} })
    const stop = () => stopWatching(watcher, waits)
    closers.push(stop)

    return { log, waits, stop, sessions, boot: () => startWatching(watcher, waits), begin: (flow: Flow) => engineRuns(engine, waits, versions)(flow, {}, new AbortController().signal).runId }
  }

  it.each([["a Run of its own", alone], ["a child Run", parent]])("keeps %s waiting across a restart, and the next watcher goes on with it at the reset", async (_name, flow) => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-usage-"))
    const clock = { now: Date.now() }
    const reset = clock.now + 4 * HOUR
    const first = watchOn(dir, clock, reset)
    await first.boot()
    const runId = first.begin(flow)
    const status = () => first.log.run(runId)
    await vi.waitFor(() => expect(status()).toMatchObject({ status: "waiting", pausedUntil: new Date(reset).toISOString() }), LOADED)

    await first.stop()
    expect(status()?.status).toBe("waiting")

    clock.now += HOUR
    const second = watchOn(dir, clock, reset)
    await second.boot()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(status()?.status).toBe("waiting")
    expect(second.sessions).toEqual([])

    clock.now = reset
    await vi.waitFor(() => expect(status()?.status).toBe("succeeded"), LOADED)
    expect(second.sessions).toEqual(["s1"])
    // Every Run it started has ended, and none was started twice.
    expect(second.log.runs().map(r => r.status)).toEqual(flow === parent ? ["succeeded", "succeeded"] : ["succeeded"])
  })

  it("stops waiting for good when the Run is stopped, and a restart leaves it stopped", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-usage-"))
    const clock = { now: Date.now() }
    const first = watchOn(dir, clock, clock.now + HOUR)
    await first.boot()
    const runId = first.begin(alone)
    await vi.waitFor(() => expect(first.log.run(runId)?.status).toBe("waiting"), LOADED)
    await first.waits.stop(runId, "stopped by someone")
    expect(first.log.run(runId)).toMatchObject({ status: "stopped", reason: "stopped by someone" })
    await first.stop()

    clock.now += 2 * HOUR
    const second = watchOn(dir, clock, 0)
    await second.boot()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(second.sessions).toEqual([])
    expect(second.log.run(runId)?.status).toBe("stopped")
  })
})
