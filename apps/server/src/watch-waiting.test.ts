import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { defineAdapter } from "@fl0/adapters"
import { FlowVersions, RunAnswers, RunLeases, SqliteEventLog, openDb } from "@fl0/db"
import { fakeChannel, type FakeChannel } from "@fl0/adapters/testing"
import { Engine, HumanExecutor, SharedFolder, basicExecutors, uiChannel } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp } from "./app.ts"
import { FlowFolder } from "./flows.ts"
import { startRun } from "./start-run.ts"
import { HumanWaits, flowLoader, processWaits, type FlowLoader } from "./waiting.ts"
import { Watcher, engineRuns, startWatching, stopWatching } from "./watch.ts"

// A run's engine steps take far longer than waitFor's default second when the machine is busy running every package's tests.
const LOADED = { timeout: 15_000 }

const ask = Flow.parse({
  id: "ask-watch",
  name: "Ask",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { type: "trigger", id: "start", label: "Ready", source: "adapter", adapter: "stub", event: "issue.ready", config: {}, x: 0, y: 0 },
    { type: "human", id: "ask", label: "Ask", channel: "ui", question: "Ship it?", timeoutMin: 30, x: 200, y: 0 },
    { type: "script", id: "next", label: "Next", cmd: ["node", "-e", "0"], x: 400, y: 0 },
    { type: "script", id: "late", label: "Late", cmd: ["node", "-e", "0"], x: 400, y: 100 },
  ],
  edges: [
    { id: "start-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } },
    { id: "ask-next", from: { node: "ask", port: "answered" }, to: { node: "next", port: "in" } },
    { id: "ask-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } },
  ],
})

// The same, with a next node that takes a few seconds, so a test can stop the watcher while it runs.
const slow = Flow.parse({
  ...ask,
  id: "ask-slow",
  nodes: ask.nodes.map(n => (n.id === "next" ? { ...n, shell: "node", script: "setTimeout(() => {}, 3000)", cmd: undefined } : n)),
})
// The same, asking on a chat channel too.
const chatAsk = Flow.parse({
  ...ask,
  id: "ask-chat",
  nodes: ask.nodes.map(n => (n.id === "ask" ? { ...n, channel: undefined, channels: [{ type: "chat" }, { type: "ui" }] } : n)),
})
const known: FlowLoader = async flowId => [ask, slow, chatAsk].find(f => f.id === flowId)

const TTL = 60_000

describe("fl0 watch with runs waiting on a person", () => {
  let dir: string
  let dbPath: string
  const closers: (() => Promise<void> | void)[] = []

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-watch-wait-"))
    dbPath = join(dir, "db/fl0.db")
  })
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close()
  })

  type Options = { flow?: Flow; follow?: (runId: string) => void; now?: () => number; leaseClock?: () => number; mailbox?: boolean; real?: boolean; chat?: FakeChannel; load?: FlowLoader }

  // One fl0 process on the shared db; leaseClock stands in for time passing between processes.
  // real builds its waits as fl0 watch does, polling every 20 ms on its own; mailbox: false leaves serve without one.
  // chat is the outside system both processes would reach, so one fake is shared between them.
  const proc = (owner: string, { now = Date.now, leaseClock = Date.now, mailbox = true, real = false, follow, chat, load = known }: Options = {}) => {
    const log = new SqliteEventLog(openDb(dbPath))
    const channels = { ui: uiChannel, ...(chat && { chat }) }
    const engine = new Engine({ log, executors: { ...basicExecutors, human: new HumanExecutor(channels) }, workspaces: new SharedFolder(dir), channels })
    const db = openDb(dbPath)
    const leases = new RunLeases(db, owner, TTL, leaseClock)
    const waits = real
      ? processWaits("watch", db, { engine, log, load, now, pollMs: 20, follow })
      : new HumanWaits({ engine, log, load, now, leases, answers: mailbox ? new RunAnswers(db) : undefined, follow })
    closers.push(() => waits.close())

    return { log, engine, waits, leases, versions: new FlowVersions(openDb(dbPath)) }
  }

  // fl0 watch: a stub adapter whose trigger fires when the test says so.
  const stubAdapter = (fires: ((payload: unknown) => unknown)[] = []) =>
    defineAdapter({
      id: "stub",
      connect: async () => {},
      triggers: { "issue.ready": { config: z.object({}), payload: z.unknown(), watch: (_c: unknown, fire: (p: unknown) => unknown) => (fires.push(fire), () => {}) } },
      ops: {},
    })
  const watch = async (owner: string, options?: Options) => {
    const p = proc(owner, options)
    const fires: ((payload: unknown) => unknown)[] = []
    const stub = stubAdapter(fires)
    const watcher = new Watcher({ flows: [options?.flow ?? ask], adapters: { stub }, start: engineRuns(p.engine, p.waits, p.versions), stop: (id, reason) => p.waits.stop(id, reason), print: () => {} })
    await startWatching(watcher, p.waits)
    closers.push(() => stopWatching(watcher, p.waits))
    const fire = (key: string) => fires.forEach(f => f({ issue: { key } }))

    return { ...p, watcher, fire }
  }

  // fl0 serve's answer endpoint on the same db.
  const serve = (options?: Options) => {
    const p = proc("serve:s", options)
    const flows = new FlowFolder(dir, () => [], {})
    const app = createApp({ flows, versions: new FlowVersions(openDb(":memory:")), skills: () => [], runs: { engine: p.engine, log: p.log, waits: p.waits } })
    const answer = (runId: string) =>
      app.request(`/api/runs/${runId}/answer`, { method: "POST", body: JSON.stringify({ nodeId: "ask", answer: "yes" }), headers: { "content-type": "application/json" } })

    return { ...p, answer }
  }

  const status = (log: SqliteEventLog, runId: string) => log.runs().find(r => r.id === runId)?.status
  const nodesRun = (log: SqliteEventLog, runId: string) => log.read(runId).flatMap(e => (e.kind === "node.started" ? [e.nodeId] : []))
  const waitingRun = async (log: SqliteEventLog) => {
    await vi.waitFor(() => expect(log.runs().some(r => r.status === "waiting")).toBe(true), LOADED)

    return log.runs().find(r => r.status === "waiting")!.id
  }

  it("keeps a waiting run across a restart, and the new watcher resumes it when answered from the canvas", async () => {
    const a = await watch("watch:a")
    a.fire("FL0-1")
    const runId = await waitingRun(a.log)
    expect(a.watcher.running()).toEqual([])
    await stopWatching(a.watcher, a.waits)
    expect(status(a.log, runId)).toBe("waiting")

    const followed: string[] = []
    const b = await watch("unused", { real: true, follow: id => followed.push(id) })
    // Its events are printed, though this watcher didn't start it.
    expect(followed).toEqual([runId])
    const res = await serve().answer(runId)

    expect(res.status).toBe(202)
    expect(await res.json()).toMatchObject({ queued: true, owner: expect.stringMatching(/^watch:\d+:/) })
    await vi.waitFor(() => expect(status(b.log, runId)).toBe("succeeded"), LOADED)
    expect(nodesRun(b.log, runId)).toEqual(["start", "ask", "next"])
  })

  it("leaves a waiting run waiting when its Flow is switched off, and resumes it on its answer", async () => {
    let on = true
    const p = proc("watch:off")
    const fires: ((payload: unknown) => unknown)[] = []
    const watcher = new Watcher({ flows: [ask], adapters: { stub: stubAdapter(fires) }, start: engineRuns(p.engine, p.waits, p.versions), enabled: () => on, print: () => {} })
    await startWatching(watcher, p.waits)
    closers.push(() => stopWatching(watcher, p.waits))
    fires.forEach(f => f({ issue: { key: "FL0-1" } }))
    const runId = await waitingRun(p.log)

    on = false
    fires.forEach(f => f({ issue: { key: "FL0-2" } }))
    expect(status(p.log, runId)).toBe("waiting")
    expect(p.log.runs()).toHaveLength(1)

    expect(await p.waits.offer(runId, "ask", "yes", { channel: "ui", by: "alice" })).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(status(p.log, runId)).toBe("succeeded"), LOADED)
    expect(nodesRun(p.log, runId)).toContain("next")
  })

  it("hears an answer on a channel only in the process holding the run, so the run goes on once", async () => {
    const chat = fakeChannel("chat")
    const a = await watch("watch:a", { flow: chatAsk, chat })
    a.fire("FL0-1")
    const runId = await waitingRun(a.log)
    // Another process up on the same db leaves the run, and its channel, to the holder.
    const b = proc("watch:b", { chat })
    await b.waits.resume()

    chat.answer({ channel: "chat", n: 1 }, "yes", "@ann")

    await vi.waitFor(() => expect(status(a.log, runId)).toBe("succeeded"), LOADED)
    expect(nodesRun(a.log, runId)).toEqual(["start", "ask", "next"])
    expect(a.log.read(runId).filter(e => e.kind === "node.answered")).toEqual([expect.objectContaining({ answer: "yes", channel: "chat", by: "@ann" })])
  })

  it("listens on the run's channels in the process that takes it over", async () => {
    const chat = fakeChannel("chat")
    const a = await watch("watch:a", { flow: chatAsk, chat })
    a.fire("FL0-1")
    const runId = await waitingRun(a.log)
    await stopWatching(a.watcher, a.waits)
    // Stopped, it no longer hears the channel.
    chat.answer({ channel: "chat", n: 1 }, "too soon", "@ann")
    expect(status(a.log, runId)).toBe("waiting")

    const b = proc("watch:b", { chat })
    await b.waits.resume()
    chat.answer({ channel: "chat", n: 1 }, "yes", "@bob")

    await vi.waitFor(() => expect(status(b.log, runId)).toBe("succeeded"), LOADED)
    expect(b.log.read(runId).filter(e => e.kind === "node.answered")).toEqual([expect.objectContaining({ answer: "yes", by: "@bob" })])
  })

  it("times out at once a run whose deadline passed while no watcher was up", async () => {
    const a = await watch("watch:a")
    a.fire("FL0-1")
    const runId = await waitingRun(a.log)
    await stopWatching(a.watcher, a.waits)

    const b = await watch("watch:b", { now: () => Date.now() + 31 * 60_000 })

    await vi.waitFor(() => expect(status(b.log, runId)).toBe("succeeded"), LOADED)
    expect(nodesRun(b.log, runId)).toEqual(["start", "ask", "late"])
  })

  it("stops a run it resumed after an answer when it stops, rather than leaving it running", async () => {
    const w = await watch("watch:a", { flow: slow })
    w.fire("FL0-1")
    const runId = await waitingRun(w.log)
    void w.waits.answer(runId, "ask", "yes")
    await vi.waitFor(() => expect(nodesRun(w.log, runId)).toContain("next"), LOADED)

    await stopWatching(w.watcher, w.waits)

    // Its node is killed, as for a run the watcher started; either way the run has ended in fl0.db.
    expect(["stopped", "failed"]).toContain(status(w.log, runId))
    expect(w.leases.holder(runId)).toBeUndefined()
  }, 10_000)

  it("reads the run list once per tick, however many runs it holds", async () => {
    const w = await watch("watch:a")
    w.fire("FL0-1")
    w.fire("FL0-2")
    await vi.waitFor(() => expect(w.log.runs().filter(r => r.status === "waiting")).toHaveLength(2), LOADED)
    const runs = vi.spyOn(w.log, "runs")

    await w.waits.tick()

    expect(runs).toHaveBeenCalledTimes(1)
  })

  it("stops a ticket's run as fl0 stop does when a cancelRunning trigger fires for it, then starts a new one", async () => {
    const busy = Flow.parse({
      ...ask,
      id: "busy",
      nodes: [
        { type: "trigger", id: "start", label: "Ready", source: "adapter", adapter: "stub", event: "issue.ready", config: {}, overlap: "cancelRunning", x: 0, y: 0 },
        { type: "script", id: "work", label: "Work", cmd: ["node", "-e", "setTimeout(() => {}, 3000)"], x: 200, y: 0 },
      ],
      edges: [{ id: "start-work", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }],
    })
    const w = await watch("watch:w", { flow: busy })
    w.fire("FL0-1")
    await vi.waitFor(() => expect(w.log.runs().some(r => nodesRun(w.log, r.id).includes("work"))).toBe(true), LOADED)
    const first = w.log.runs()[0]!.id
    w.fire("FL0-1")

    await vi.waitFor(() => expect(w.log.runs()).toHaveLength(2), LOADED)
    expect(status(w.log, first)).toBe("stopped")
    expect(w.watcher.running().map(r => r.runId)).not.toContain(first)
  })

  it("starts a new run for a ticket whose last run is waiting", async () => {
    const w = await watch("watch:a")
    w.fire("FL0-1")
    await waitingRun(w.log)
    w.fire("FL0-1")

    await vi.waitFor(() => expect(w.log.runs().filter(r => r.status === "waiting")).toHaveLength(2), LOADED)
  })

  describe("with fl0 serve on the same fl0.db", () => {
    it("leaves the watcher's run to it, and hands it the canvas's answer through the mailbox", async () => {
      const w = await watch("watch:a")
      w.fire("FL0-1")
      const runId = await waitingRun(w.log)
      const s = serve({ now: () => Date.now() + 31 * 60_000 })

      // Past its deadline for serve, but the watcher holds the lease, so serve doesn't time it out.
      await s.waits.resume()
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(nodesRun(s.log, runId)).toEqual(["start", "ask"])

      const res = await s.answer(runId)
      expect(res.status).toBe(202)
      expect(await res.json()).toMatchObject({ queued: true, owner: "watch:a" })
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(status(s.log, runId)).toBe("waiting")

      await w.waits.tick()
      await vi.waitFor(() => expect(status(w.log, runId)).toBe("succeeded"), LOADED)
      expect(nodesRun(w.log, runId)).toEqual(["start", "ask", "next"])
    })

    // As a second submission queued for a wait the Node has since moved past: the owner takes the row, and the engine refuses it.
    it("leaves a Run waiting when the mailbox hands its owner an answer for an earlier wait", async () => {
      const w = await watch("watch:a")
      w.fire("FL0-1")
      const runId = await waitingRun(w.log)
      const wait = w.log.read(runId).find(e => e.kind === "node.waiting")!.seq
      new RunAnswers(openDb(dbPath)).post(runId, "ask", "yes", wait - 1)

      await w.waits.tick()
      await new Promise(resolve => setTimeout(resolve, 50))

      expect(status(w.log, runId)).toBe("waiting")
      expect(w.log.read(runId).map(e => e.kind)).not.toContain("node.answered")
    })

    it("refuses with a clear 409 an answer it can't deliver to the run's owner", async () => {
      const w = await watch("watch:a")
      w.fire("FL0-1")
      const runId = await waitingRun(w.log)

      const res = await serve({ mailbox: false }).answer(runId)

      expect(res.status).toBe(409)
      expect(((await res.json()) as { error: string }).error).toMatch(/can't be delivered to the fl0 process looking after it/)
      expect(status(w.log, runId)).toBe("waiting")
    })

    it("takes over a run whose watcher died once its lease lapses, and the watcher then leaves it alone", async () => {
      // The watcher's deadline comes due 1.5 s after it arms, by when serve has answered and finished the run.
      const w = await watch("watch:a", { now: () => Date.now() + 30 * 60_000 - 1_500 })
      w.fire("FL0-1")
      const runId = await waitingRun(w.log)

      const s = serve({ leaseClock: () => Date.now() + TTL + 1 })
      await s.waits.resume()
      expect(s.leases.holder(runId)).toBe("serve:s")
      const res = await s.answer(runId)
      expect(res.status).toBe(202)
      expect(await res.json()).not.toMatchObject({ queued: true })
      await vi.waitFor(() => expect(status(s.log, runId)).toBe("succeeded"), LOADED)

      // The watcher ticks, then its old deadline passes: it neither leases the finished run again nor times it out.
      await w.waits.tick()
      expect(w.leases.holder(runId)).toBeUndefined()
      await new Promise(resolve => setTimeout(resolve, 2_000))
      expect(w.log.read(runId).map(e => e.kind)).not.toContain("node.timed-out")
      expect(nodesRun(w.log, runId)).toEqual(["start", "ask", "next"])
      expect(w.leases.holder(runId)).toBeUndefined()
    }, 10_000)
  })

  describe("after a release that changed its Flow", () => {
    // The Flow as a release ships it: a file, which the next release replaces.
    // With an End, as a Flow file must have to load.
    const filed = {
      ...ask,
      nodes: [...ask.nodes, { type: "end", id: "done", label: "Done", x: 600, y: 0 }],
      edges: [...ask.edges, { id: "next-done", from: { node: "next", port: "out" }, to: { node: "done", port: "in" } }, { id: "late-done", from: { node: "late", port: "out" }, to: { node: "done", port: "in" } }],
    }
    const answeredGoesLate = { edges: filed.edges.map(e => (e.id === "ask-next" ? { ...e, to: { node: "late", port: "in" } } : e)) }
    const shipped = () => join(dir, "shipped")
    const folder = () => new FlowFolder(shipped(), () => [], { stub: stubAdapter() })
    const ship = async (flow: unknown) => {
      mkdirSync(shipped(), { recursive: true })
      writeFileSync(join(shipped(), "ask-watch.json"), JSON.stringify(flow))
      const entry = await folder().get("ask-watch")
      if (!entry?.ok) throw new Error(`ask-watch did not load: ${JSON.stringify(entry?.issues)}`)

      return entry.flow
    }
    // The loader fl0 watch uses: the version history, then the file.
    const fromFile: FlowLoader = (...args) => flowLoader(new FlowVersions(openDb(dbPath)), folder())(...args)
    // fl0 watch as the CLI builds it, watching the Flow its file holds now.
    const release = (flow: Flow, load = fromFile) => watch("unused", { real: true, flow, load })

    it("resumes a waiting run on the version it started on, though the file now has a newer one", async () => {
      const a = await release(await ship(filed))
      a.fire("FL0-1")
      const runId = await waitingRun(a.log)
      await stopWatching(a.watcher, a.waits)

      const b = await release(await ship({ ...filed, ...answeredGoesLate, version: 2 }))
      expect(await b.waits.offer(runId, "ask", "yes")).toMatchObject({ ok: true })

      await vi.waitFor(() => expect(status(b.log, runId)).toBe("succeeded"), LOADED)
      expect(nodesRun(b.log, runId)).toEqual(["start", "ask", "next", "done"])
      expect(b.log.runs().find(r => r.id === runId)?.flowVersion).toBe(1)
      expect(b.versions.list("ask-watch").map(v => v.version)).toEqual([1])
    })

    it("resumes each run on the graph it started with when the file was edited without raising its version", async () => {
      const a = await release(await ship(filed))
      a.fire("FL0-1")
      const first = await waitingRun(a.log)
      await stopWatching(a.watcher, a.waits)

      const b = await release(await ship({ ...filed, ...answeredGoesLate }))
      b.fire("FL0-2")
      await vi.waitFor(() => expect(b.log.runs().filter(r => r.status === "waiting")).toHaveLength(2), LOADED)
      const second = b.log.runs().find(r => r.id !== first)!.id
      await stopWatching(b.watcher, b.waits)

      const c = await release(await ship({ ...filed, version: 2 }))
      await c.waits.offer(first, "ask", "yes")
      await c.waits.offer(second, "ask", "yes")

      await vi.waitFor(() => expect([status(c.log, first), status(c.log, second)]).toEqual(["succeeded", "succeeded"]), LOADED)
      expect(nodesRun(c.log, first)).toEqual(["start", "ask", "next", "done"])
      expect(nodesRun(c.log, second)).toEqual(["start", "ask", "late", "done"])
      // Both graphs under v1 are kept, as variants, and each run named its own by hash rather than pinning a copy.
      expect(new Set(c.versions.list("ask-watch").map(v => `${v.version}·${v.hash}`)).size).toBe(2)
      expect([c.versions.forRun(first), c.versions.forRun(second)]).toEqual([undefined, undefined])
    })

    it("records the Flow for a run started by hand too, as fl0 run does", () => {
      const p = proc("run:a")

      const runId = startRun(p.engine, p.versions, ask, {})
      startRun(p.engine, p.versions, ask, {})

      expect(p.log.runs().map(r => r.id)).toContain(runId)
      expect(p.versions.list("ask-watch").map(v => v.version)).toEqual([1])
    })

    it("says once, not on every poll, that a waiting run's Flow version can't be found", async () => {
      const a = await watch("watch:a")
      a.fire("FL0-1")
      const runId = await waitingRun(a.log)
      await stopWatching(a.watcher, a.waits)
      const error = vi.spyOn(console, "error").mockImplementation(() => {})
      closers.push(() => error.mockRestore())

      const b = await release(ask, async () => undefined)
      const polls = vi.spyOn(b.log, "runs")
      await vi.waitFor(() => expect(polls.mock.calls.length).toBeGreaterThan(3), LOADED)
      expect((await b.waits.offer(runId, "ask", "yes")).ok).toBe(false)

      expect(error.mock.calls.map(c => String(c[0]))).toEqual([`run ${runId} can't go on: ask-watch v1 can't be found`])
      expect(status(b.log, runId)).toBe("waiting")
    })
  })
})
