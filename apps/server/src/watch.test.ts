import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { z } from "zod"
import { NOT_STARTED, defineAdapter, processMemory, type Adapter, type TriggerMemory } from "@fl0/adapters"
import { SqliteEventLog, TriggerSeen, WatcherLines, openDb, type RunEnd } from "@fl0/db"
import { Flow } from "@fl0/graph"
import { checkFailures } from "./failure-pause.ts"
import { FlowSwitch } from "./flow-switch.ts"
import { FlowFolder, formatFlow } from "./flows.ts"
import { buildLogs, parseLogFilter } from "./logs.ts"
import { Watcher, lastTick, memoryScope, subjectOf, type StartRun } from "./watch.ts"

const at = { x: 0, y: 0 }

function flow(id: string, event = "issue.ready", config: Record<string, string> = { project: "TST" }) {
  return Flow.parse({
    id, name: id, version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "adapter", adapter: "stub", event, config, ...at },
      { id: "manual", type: "trigger", label: "By hand", source: "manual", ...at },
    ],
    edges: [],
  })
}

// An adapter whose triggers fire only when the test says so.
function stubAdapter() {
  const watchers: { event: string; config: unknown; fire: (p: unknown) => Promise<unknown> | undefined; memory?: TriggerMemory; stopped: boolean }[] = []
  let connects = 0
  const trigger = (event: string, carryMemory?: true) => ({
    ...(carryMemory && { carryMemory }),
    config: z.object({ project: z.string(), intervalSec: z.coerce.number().optional(), concurrency: z.coerce.number().optional() }),
    payload: z.unknown(),
    watch(config: unknown, fire: (p: unknown) => Promise<unknown> | undefined, memory?: TriggerMemory) {
      const w = { event, config, fire, memory, stopped: false }
      watchers.push(w)
      return () => void (w.stopped = true)
    },
  })
  const adapter: Adapter = defineAdapter({
    id: "stub",
    connect: async () => void connects++,
    triggers: { "issue.ready": trigger("issue.ready"), "issue.labelled": trigger("issue.labelled"), "issue.queue": trigger("issue.queue", true) },
    ops: {},
  })
  return {
    adapter,
    watchers,
    connects: () => connects,
    fire: (event: string, payload: unknown) => watchers.filter(w => w.event === event && !w.stopped).forEach(w => w.fire(payload)),
  }
}

// Runs that end only when the test finishes them, or when they are asked to stop.
function stubRuns() {
  const runs: { runId: string; flowId: string; flow: Flow; trigger: unknown; finish: () => void; signal: AbortSignal }[] = []
  const start: StartRun = (flow, trigger, signal) => {
    const runId = `run-${runs.length + 1}`
    let finish!: () => void
    const done = new Promise<void>(resolve => {
      finish = resolve
      signal.addEventListener("abort", () => resolve())
    })
    runs.push({ runId, flowId: flow.id, flow, trigger, finish, signal })
    return { runId, done }
  }
  return { runs, start }
}

const settle = () => new Promise(r => setTimeout(r, 0))
const ready = (key: string) => ({ issue: { key, title: key } })

describe("fl0 watch", () => {
  it("watches each adapter trigger with its parsed config, connecting each adapter once", async () => {
    const stub = stubAdapter()
    const lines: string[] = []
    const watcher = new Watcher({
      flows: [flow("a"), flow("b", "issue.labelled", { project: "TST", intervalSec: "5" })],
      adapters: { stub: stub.adapter }, start: stubRuns().start, print: l => lines.push(l),
    })
    expect(await watcher.start()).toBe(2)
    expect(stub.connects()).toBe(1)
    expect(stub.watchers.map(w => w.config)).toEqual([{ project: "TST" }, { project: "TST", intervalSec: 5 }])
    expect(lines).toEqual(["watching a@v1/start (stub issue.ready)", "watching b@v1/start (stub issue.labelled)"])
  })

  it("never arms a Subflow, whatever triggers it has", async () => {
    const stub = stubAdapter()
    const lines: string[] = []
    const subflow = Flow.parse({ ...flow("sub"), kind: "subflow" })
    const watcher = new Watcher({ flows: [subflow, flow("a")], adapters: { stub: stub.adapter }, start: stubRuns().start, print: l => lines.push(l) })
    expect(await watcher.start()).toBe(1)
    expect(lines).toEqual(["watching a@v1/start (stub issue.ready)"])
  })

  it("starts a run with the trigger's payload as its trigger", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [flow("a")], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()
    stub.fire("issue.ready", ready("TST-1"))
    expect(runs).toMatchObject([{ flowId: "a", trigger: ready("TST-1") }])
  })

  it("runs one run per ticket at a time, across flows, and frees the ticket when the run ends", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const lines: string[] = []
    const watcher = new Watcher({ flows: [flow("a"), flow("b")], adapters: { stub: stub.adapter }, start, print: l => lines.push(l) })
    await watcher.start()

    stub.fire("issue.ready", ready("TST-1"))
    stub.fire("issue.ready", ready("TST-2"))
    expect(runs.map(r => [r.flowId, subjectOf(r.trigger)])).toEqual([["a", "TST-1"], ["a", "TST-2"]])
    expect(lines).toContain("TST-1: run run-1 (a) is still going, so b does not start")
    expect(watcher.running().map(r => r.subject)).toEqual(["TST-1", "TST-2"])

    runs[0]!.finish()
    await settle()
    stub.fire("issue.ready", ready("TST-1"))
    // Flow a takes TST-1 again, and b is turned away once more.
    expect(runs.map(r => [r.flowId, subjectOf(r.trigger)])).toEqual([["a", "TST-1"], ["a", "TST-2"], ["a", "TST-1"]])
  })

  it("gives the trigger the run's end, or undefined when the ticket already has a run going", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [flow("a")], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()
    const fire = stub.watchers[0]!.fire
    const done = fire(ready("TST-1"))
    expect(done).toBeInstanceOf(Promise)
    expect(fire(ready("TST-1"))).toBeUndefined()
    let ended = false
    void done!.then(() => (ended = true))
    await settle()
    expect(ended).toBe(false)
    runs[0]!.finish()
    await settle()
    expect(ended).toBe(true)
    await watcher.stop()
    expect(fire(ready("TST-2"))).toBeUndefined()
  })

  it("does not limit payloads without a ticket", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [flow("a")], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()
    stub.fire("issue.ready", { other: 1 })
    stub.fire("issue.ready", { other: 1 })
    expect(runs).toHaveLength(2)
  })

  it("frees the ticket when a run fails or cannot start", async () => {
    const stub = stubAdapter()
    const lines: string[] = []
    let calls = 0
    const start: StartRun = () => {
      calls++
      if (calls === 1) throw new Error("no workspace")
      return { runId: `run-${calls}`, done: Promise.reject(new Error("boom")) }
    }
    const watcher = new Watcher({ flows: [flow("a")], adapters: { stub: stub.adapter }, start, print: l => lines.push(l) })
    await watcher.start()
    stub.fire("issue.ready", ready("TST-1"))
    stub.fire("issue.ready", ready("TST-1"))
    await settle()
    stub.fire("issue.ready", ready("TST-1"))
    expect(calls).toBe(3)
    expect(lines).toContain("a: could not start a run: no workspace")
    expect(lines).toContain("a: run run-2 failed: boom")
  })

  it("records its lines for the Logs page: a Run that could not start, and a queue skip once per ticket and reason", async () => {
    const stub = stubAdapter()
    const lines = new WatcherLines(openDb(":memory:"))
    const printed: string[] = []
    const start: StartRun = () => { throw new Error("branch held by a kept worktree") }
    const watcher = new Watcher({ flows: [flow("a")], adapters: { stub: stub.adapter }, start, print: l => printed.push(l), record: line => lines.append(line) })
    await watcher.start()
    stub.fire("issue.ready", ready("PROJ-12"))
    const memory = stub.watchers[0]!.memory!
    memory.skipped!("PROJ-44", { key: "blocked", text: "blocked by an open ticket" })
    memory.skipped!("PROJ-44", { key: "blocked", text: "blocked by an open ticket" })
    await settle()

    const kept = lines.list({})
    expect(kept.find(l => l.kind === "start-failed")).toMatchObject({ level: "error", flowId: "a", ticket: "PROJ-12", message: "a: could not start a run: branch held by a kept worktree" })
    expect(kept.filter(l => l.kind === "queue-skip")).toMatchObject([{ level: "warn", flowId: "a", trigger: "start", ticket: "PROJ-44", reason: "blocked", message: "a: queue skipped PROJ-44: blocked by an open ticket" }])
    expect(kept.find(l => l.kind === "watching")).toMatchObject({ level: "info", flowId: "a" })
    expect(printed.filter(l => l.includes("queue skipped"))).toHaveLength(1)
  })

  it("records a trigger that failed to poll, masked, once per trigger and error, and it shows on the Logs page", async () => {
    const stub = stubAdapter()
    const db = openDb(":memory:")
    const lines = new WatcherLines(db)
    const printed: string[] = []
    const watcher = new Watcher({ flows: [flow("a")], adapters: { stub: stub.adapter }, start: stubRuns().start, print: l => printed.push(l), record: line => lines.append(line) })
    await watcher.start()

    const down = new Error("tracker answered 502 Bad Gateway; API_KEY=abc123")
    watcher.pollFailed("stub", "issue.ready", down)
    watcher.pollFailed("stub", "issue.ready", down)
    watcher.pollFailed("stub", "issue.ready", new Error("timed out"))

    const failed = lines.list({ levels: ["warn"] })
    expect(failed).toMatchObject([
      { kind: "poll-failed", flowId: "a", trigger: "start", message: "a/start (stub issue.ready) failed to poll: timed out" },
      { kind: "poll-failed", flowId: "a", trigger: "start", message: "a/start (stub issue.ready) failed to poll: tracker answered 502 Bad Gateway; API_KEY=****" },
    ])
    expect(printed.filter(l => l.includes("failed to poll"))).toHaveLength(2)

    const { items: entries } = buildLogs({ log: new SqliteEventLog(db), lines, flowOf: () => undefined, mask: text => text }, parseLogFilter({ flow: "a", level: "warn" }))
    expect(entries.map(e => e.kind === "watcher" && e.line.kind)).toEqual(["poll-failed", "poll-failed"])
  })

  it("records the same poll error again in a later outage, after a quiet hour or from a new watcher", async () => {
    const stub = stubAdapter()
    const lines = new WatcherLines(openDb(":memory:"))
    let now = new Date("2026-12-19T08:00:00Z")
    const make = () => new Watcher({ flows: [flow("a")], adapters: { stub: stub.adapter }, start: stubRuns().start, print: () => {}, now: () => now, record: line => lines.append(line) })
    const watcher = make()
    await watcher.start()
    const down = () => new Error("tracker answered 502 Bad Gateway")
    const count = () => lines.list({ levels: ["warn"] }).length

    watcher.pollFailed("stub", "issue.ready", down())
    now = new Date("2026-12-19T08:30:00Z")
    watcher.pollFailed("stub", "issue.ready", down())
    expect(count()).toBe(1)

    now = new Date("2026-12-26T08:00:00Z")
    watcher.pollFailed("stub", "issue.ready", down())
    expect(count()).toBe(2)

    const next = make()
    await next.start()
    next.pollFailed("stub", "issue.ready", down())
    expect(count()).toBe(3)
  })

  it("records a poll error it can't tie to one trigger without a Flow", async () => {
    const lines = new WatcherLines(openDb(":memory:"))
    const watcher = new Watcher({ flows: [], adapters: {}, start: stubRuns().start, print: () => {}, record: line => lines.append(line) })

    watcher.pollFailed("github", "trigger", new Error("gh: rate limited"))
    expect(lines.list({})).toMatchObject([{ kind: "poll-failed", level: "warn", message: "github trigger failed to poll: gh: rate limited" }])
    expect(lines.list({})[0]!.flowId).toBeUndefined()
  })

  it("stops watching, asks runs to stop and waits for them", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [flow("a")], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()
    stub.fire("issue.ready", ready("TST-1"))
    await watcher.stop()
    expect(stub.watchers.every(w => w.stopped)).toBe(true)
    expect(runs[0]!.signal.aborted).toBe(true)
    expect(watcher.running()).toEqual([])
    stub.watchers[0]!.fire(ready("TST-2"))
    expect(runs).toHaveLength(1)
  })

  it("refuses to start on an unknown adapter, an unknown trigger or a bad config", async () => {
    const stub = stubAdapter()
    const make = (f: Flow) => new Watcher({ flows: [f], adapters: { stub: stub.adapter }, start: stubRuns().start, print: () => {} })
    const other = Flow.parse({ ...flow("x"), nodes: [{ ...flow("x").nodes[0]!, adapter: "nope" }] })
    await expect(make(other).start()).rejects.toThrow('x/start: no adapter "nope"')
    await expect(make(flow("y", "pr.opened")).start()).rejects.toThrow('y/start: adapter stub has no trigger "pr.opened"')
    await expect(make(flow("z", "issue.ready", {})).start()).rejects.toThrow(/z\/start: bad config/)
    expect(stub.watchers).toEqual([])
  })

  describe("cron triggers", () => {
    const daily = Flow.parse({
      id: "daily", name: "daily", version: 1, policy: { budgetUsd: 1 },
      nodes: [{ id: "noon", type: "trigger", label: "Noon", source: "cron", cron: "0 12 * * *", ...at }],
      edges: [],
    })

    // A schedule that ticks only when the test says so.
    function stubSchedule() {
      const jobs: { cron: string; tick: () => void; stopped: boolean }[] = []
      const schedule = (cron: string, tick: () => void) => {
        const job = { cron, tick, stopped: false }
        jobs.push(job)

        return { stop: () => void (job.stopped = true), next: () => new Date("2026-12-10T12:00:00Z") }
      }

      return { jobs, schedule }
    }

    it("starts no run while its Flow is switched off, says so once, and starts one on the next tick once it is on again", async () => {
      const pickNext = Flow.parse({ ...daily, id: "pick-next" })
      const { jobs, schedule } = stubSchedule()
      const { runs, start } = stubRuns()
      const lines: string[] = []
      let on = false
      const watcher = new Watcher({ flows: [pickNext], adapters: {}, start, schedule, enabled: () => on, print: l => lines.push(l) })
      await watcher.start()

      jobs[0]!.tick()
      jobs[0]!.tick()
      expect(runs).toHaveLength(0)
      expect(lines.filter(l => l.includes("switched off"))).toEqual(["pick-next is switched off, so its triggers start no Runs"])

      on = true
      jobs[0]!.tick()
      expect(runs).toHaveLength(1)
      await watcher.stop()
    })

    it("switches a Flow off after pauseAfterFailures failed Runs in a row, and starts again once it is switched on", async () => {
      const fragile = Flow.parse({ ...daily, id: "fragile", policy: { budgetUsd: 1, pauseAfterFailures: 2 } })
      const { jobs, schedule } = stubSchedule()
      const switches = new FlowSwitch(openDb(":memory:"))
      const ended: RunEnd[] = []
      let n = 0
      const start: StartRun = () => {
        const runId = `r${++n}`
        // Each Run fails, ending a millisecond apart so they keep their order.
        const done = Promise.resolve().then(() => void ended.push({ id: runId, status: "failed", finishedAt: new Date(Date.now() + n).toISOString() }))

        return { runId, done }
      }
      const ends = (_flowId: string, { since, limit }: { since?: string; limit: number }) =>
        ended.filter(r => !since || r.finishedAt > since).sort((a, b) => b.finishedAt.localeCompare(a.finishedAt)).slice(0, limit)
      const afterRunEnd = (flow: Flow) => void checkFailures({ flowId: flow.id, policy: flow.policy.pauseAfterFailures, switches, ends })
      const watcher = new Watcher({ flows: [fragile], adapters: {}, start, schedule, enabled: id => switches.enabled(id), afterRunEnd, print: () => {} })
      await watcher.start()

      for (let i = 0; i < 3; i++) {
        jobs[0]!.tick()
        await vi.waitFor(() => expect(ended).toHaveLength(Math.min(i + 1, 2)))
      }
      expect(n).toBe(2)
      expect(switches.state("fragile")).toMatchObject({ enabled: false, by: "fl0 (2 failed Runs in a row)", runIds: ["r2", "r1"] })

      await new Promise(r => setTimeout(r, 2))
      switches.set("fragile", true, "test")
      jobs[0]!.tick()
      expect(n).toBe(3)
      await watcher.stop()
    })

    it("starts a run on each tick, with when it fired", async () => {
      const { jobs, schedule } = stubSchedule()
      const { runs, start } = stubRuns()
      const lines: string[] = []
      const watcher = new Watcher({ flows: [daily], adapters: {}, start, schedule, print: l => lines.push(l) })

      expect(await watcher.start()).toBe(1)
      expect(jobs.map(j => j.cron)).toEqual(["0 12 * * *"])
      expect(lines[0]).toMatch(/^watching daily@v1\/noon \(cron 0 12 \* \* \*, next /)

      jobs[0]!.tick()
      expect(runs).toHaveLength(1)
      expect(runs[0]!.trigger).toMatchObject({ cron: "0 12 * * *", firedAt: expect.any(String) })
    })

    it("records which cron it watches under its Flow and trigger, so the Flow filter keeps it", async () => {
      const { schedule } = stubSchedule()
      const lines = new WatcherLines(openDb(":memory:"))
      await new Watcher({ flows: [daily], adapters: {}, start: stubRuns().start, schedule, print: () => {}, record: line => lines.append(line) }).start()

      expect(lines.list({ flowId: "daily" })).toMatchObject([{ kind: "watching", flowId: "daily", trigger: "noon" }])
    })

    it("skips a tick while the last run from the same trigger is still going", async () => {
      const { jobs, schedule } = stubSchedule()
      const { runs, start } = stubRuns()
      const lines: string[] = []
      const watcher = new Watcher({ flows: [daily], adapters: {}, start, schedule, print: l => lines.push(l) })
      await watcher.start()

      jobs[0]!.tick()
      jobs[0]!.tick()
      expect(runs).toHaveLength(1)
      expect(lines.at(-1)).toBe("cron daily/noon: run run-1 (daily) is still going, so daily does not start")

      runs[0]!.finish()
      await new Promise(r => setTimeout(r, 0))
      jobs[0]!.tick()
      expect(runs).toHaveLength(2)
    })

    it("stops the schedule when the watcher stops", async () => {
      const { jobs, schedule } = stubSchedule()
      const { runs, start } = stubRuns()
      const watcher = new Watcher({ flows: [daily], adapters: {}, start, schedule, print: () => {} })
      await watcher.start()
      await watcher.stop()

      expect(jobs[0]!.stopped).toBe(true)
      jobs[0]!.tick()
      expect(runs).toEqual([])
    })

    describe("catching up a missed tick", () => {
      const catchup = (catchupMin?: number, cron = "0 12 * * *") => Flow.parse({
        id: "daily", name: "daily", version: 1, policy: { budgetUsd: 1 },
        nodes: [{ id: "noon", type: "trigger", label: "Noon", source: "cron", cron, ...(catchupMin ? { catchupMin } : {}), ...at }],
        edges: [],
      })
      // Local time, as the schedule reads its expression.
      const day = (d: number, hour: number, min = 0) => new Date(2026, 11, d, hour, min)

      // Watchers that share one memory, as restarts of fl0 watch share fl0.db, each started at a time the test gives.
      function restarts(flow: Flow, memory: (scope: string) => TriggerMemory = shared()) {
        const { runs, start } = stubRuns()
        const lines: string[] = []
        const clock = { now: day(1, 0) }
        const boot = async (now: Date) => {
          const { jobs, schedule } = stubSchedule()
          clock.now = now
          const watcher = new Watcher({ flows: [flow], adapters: {}, start, schedule, memory, now: () => clock.now, print: l => lines.push(l) })
          await watcher.start()

          return { watcher, jobs }
        }

        return { runs, lines, clock, boot }
      }

      function shared() {
        const memories = new Map<string, TriggerMemory>()

        return (scope: string) => memories.get(scope) ?? memories.set(scope, processMemory()).get(scope)!
      }

      it("starts one run for a tick missed within catchupMin", async () => {
        const { runs, lines, boot } = restarts(catchup(120))

        await (await boot(day(1, 11))).watcher.stop()
        expect(runs).toEqual([])

        await boot(day(2, 13))
        expect(runs).toHaveLength(1)
        expect(runs[0]!.trigger).toEqual({ firedAt: day(2, 13).toISOString(), cron: "0 12 * * *", tick: day(2, 12).toISOString(), catchup: true })
        expect(lines).toContain(`daily/noon: catching up the tick missed at ${day(2, 12).toLocaleString()}`)
      })

      it("does not catch the same tick up again on the next restart", async () => {
        const { runs, boot } = restarts(catchup(120))
        await (await boot(day(1, 11))).watcher.stop()
        const second = await boot(day(2, 13))
        runs[0]!.finish()
        await second.watcher.stop()

        await boot(day(2, 13, 5))
        expect(runs).toHaveLength(1)
      })

      it("starts none without catchupMin, nor when the field is added after the tick has passed", async () => {
        const memory = shared()
        const { runs, boot } = restarts(catchup(), memory)
        await (await boot(day(1, 11))).watcher.stop()
        await (await boot(day(2, 13))).watcher.stop()
        expect(runs).toEqual([])

        const later = restarts(catchup(120), memory)
        await later.boot(day(2, 13, 5))
        expect(later.runs).toEqual([])
      })

      it("starts none for a tick missed longer ago than catchupMin", async () => {
        const { runs, boot } = restarts(catchup(120))
        await (await boot(day(1, 11))).watcher.stop()

        await boot(day(2, 15))
        expect(runs).toEqual([])
      })

      it("catches up only the most recent of several missed ticks", async () => {
        const { runs, boot } = restarts(catchup(120, "0 * * * *"))
        await (await boot(day(1, 11, 30))).watcher.stop()

        await boot(day(1, 15, 10))
        expect(runs.map(r => r.trigger)).toMatchObject([{ tick: day(1, 15).toISOString() }])
      })

      it("takes a silent baseline on a trigger's first start, just after a tick", async () => {
        const { runs, boot } = restarts(catchup(120))

        await boot(day(2, 12, 1))
        expect(runs).toEqual([])
      })

      it("does not catch up a tick that fired while watching", async () => {
        const { runs, clock, boot } = restarts(catchup(120))
        const first = await boot(day(1, 11))
        clock.now = day(1, 12)
        first.jobs[0]!.tick()
        expect(runs).toHaveLength(1)
        runs[0]!.finish()
        await first.watcher.stop()

        await boot(day(1, 12, 30))
        expect(runs).toHaveLength(1)
      })

      it("does not catch up a tick it skipped because the last run was still going", async () => {
        const { runs, clock, boot } = restarts(catchup(120, "0 * * * *"))
        const first = await boot(day(1, 11, 30))
        clock.now = day(1, 12)
        first.jobs[0]!.tick()
        clock.now = day(1, 13)
        first.jobs[0]!.tick()
        expect(runs).toHaveLength(1)
        await first.watcher.stop()

        await boot(day(1, 13, 20))
        expect(runs).toHaveLength(1)
      })

      it("catches up a tick that came while the watcher was stopping", async () => {
        const { runs, clock, boot } = restarts(catchup(120))
        const first = await boot(day(1, 11))
        const stopped = first.watcher.stop()
        clock.now = day(1, 12)
        first.jobs[0]!.tick()
        await stopped
        expect(runs).toEqual([])

        await boot(day(1, 12, 20))
        expect(runs.map(r => r.trigger)).toMatchObject([{ tick: day(1, 12).toISOString(), catchup: true }])
      })

      it("offers the tick again when the watcher stopped before its run got room", async () => {
        const flow = Flow.parse({
          id: "daily", name: "daily", version: 1, policy: { budgetUsd: 1, maxRuns: 1 },
          nodes: [
            { id: "noon", type: "trigger", label: "Noon", source: "cron", cron: "0 12 * * *", catchupMin: 120, ...at },
            { id: "one", type: "trigger", label: "One", source: "cron", cron: "0 13 * * *", ...at },
          ],
          edges: [],
        })
        const { runs, clock, boot } = restarts(flow)
        await (await boot(day(1, 11))).watcher.stop()
        const second = await boot(day(2, 11))
        clock.now = day(2, 11, 30)
        second.jobs[1]!.tick()
        clock.now = day(2, 12)
        second.jobs[0]!.tick()
        expect(runs).toHaveLength(1)
        await second.watcher.stop()
        await settle()

        await boot(day(2, 12, 30))
        expect(runs.map(r => r.trigger)).toMatchObject([{ cron: "0 13 * * *" }, { tick: day(2, 12).toISOString(), catchup: true }])
      })

      it("keeps the last fired tick in the run database, one row per trigger", async () => {
        const db = openDb(":memory:")
        const scopes: string[] = []
        const { runs, boot } = restarts(catchup(120), scope => (scopes.push(scope), new TriggerSeen(db, scope)))
        await (await boot(day(1, 11))).watcher.stop()
        const second = await boot(day(2, 13))
        expect(runs).toHaveLength(1)
        runs[0]!.finish()
        await second.watcher.stop()

        await boot(day(2, 13, 5))
        expect(runs).toHaveLength(1)
        expect(new TriggerSeen(db, scopes[0]!).keys()).toEqual([day(2, 12).toISOString()])
      })
    })
  })

  describe("lastTick", () => {
    it("is the schedule's most recent tick at or before a time", () => {
      expect(lastTick("0 12 * * *", new Date(2026, 11, 2, 13))).toEqual(new Date(2026, 11, 2, 12))
      expect(lastTick("0 12 * * *", new Date(2026, 11, 2, 12))).toEqual(new Date(2026, 11, 2, 12))
      expect(lastTick("0 12 * * *", new Date(2026, 11, 2, 11, 59))).toEqual(new Date(2026, 11, 1, 12))
    })
  })
})

describe("a usage limit in force", () => {
  const cron = Flow.parse({ ...flow("nightly"), nodes: [{ id: "start", type: "trigger", label: "Nightly", source: "cron", cron: "0 12 * * *", ...at }] })
  const limit = { provider: "claude" as const, until: Date.parse("2030-01-01T14:30:00Z") }

  it("hands a trigger's event back until the reset, says so once, and leaves Flows that don't use it alone", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const lines: string[] = []
    let limited = true
    const watcher = new Watcher({ flows: [flow("a"), flow("b", "issue.labelled"), flow("q", "issue.queue")], adapters: { stub: stub.adapter }, start, limited: f => (limited && f.id !== "b" ? limit : undefined), print: l => lines.push(l) })
    await watcher.start()
    const of = (event: string) => stub.watchers.find(w => w.event === event)!.fire

    expect(await of("issue.ready")(ready("TST-1"))).toBe(NOT_STARTED)
    expect(await of("issue.ready")(ready("TST-1"))).toBe(NOT_STARTED)
    expect(of("issue.queue")(ready("TST-2"))).toBeUndefined()
    void of("issue.labelled")(ready("TST-3"))
    expect(runs.map(r => r.flowId)).toEqual(["b"])
    expect(lines.filter(l => l.startsWith("a: the claude usage limit is reached, so its triggers start no Runs until"))).toHaveLength(1)

    limited = false
    void of("issue.ready")(ready("TST-1"))
    expect(runs.map(r => r.flowId)).toEqual(["b", "a"])
    await watcher.stop()
  })

  it("keeps only a schedule's latest tick, and starts it once the limit has reset", async () => {
    vi.useFakeTimers()
    try {
      const { runs, start } = stubRuns()
      let tick = () => {}
      let limited = true
      const watcher = new Watcher({ flows: [cron], adapters: {}, start, schedule: (_c, t) => ((tick = t), { stop: () => {}, next: () => null }), limited: () => (limited ? limit : undefined), switchPollMs: 1000, print: () => {} })
      await watcher.start()

      tick()
      tick()
      await vi.advanceTimersByTimeAsync(5000)
      expect(runs).toHaveLength(0)

      limited = false
      await vi.advanceTimersByTimeAsync(1000)
      expect(runs).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(5000)
      expect(runs).toHaveLength(1)
      const stopping = watcher.stop()
      await vi.advanceTimersByTimeAsync(1000)
      await stopping
    } finally {
      vi.useRealTimers()
    }
  })

  it("holds Runs already queued for room too", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    let limited = false
    const one = Flow.parse({ ...flow("a"), policy: { budgetUsd: 1, maxRuns: 1 } })
    const watcher = new Watcher({ flows: [one], adapters: { stub: stub.adapter }, start, limited: () => (limited ? limit : undefined), print: () => {} })
    await watcher.start()
    stub.fire("issue.ready", ready("TST-1"))
    stub.fire("issue.ready", ready("TST-2"))

    limited = true
    runs[0]!.finish()
    await settle()
    expect(runs).toHaveLength(1)
    await watcher.stop()
  })
})

describe("a Flow's maxRuns", () => {
  const limited = (max: number) => Flow.parse({ ...flow("a"), policy: { budgetUsd: 1, maxRuns: max } })

  it("starts up to the limit, then starts each waiting run, oldest first, as one ends", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [limited(2)], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()

    for (const key of ["TST-1", "TST-2", "TST-3", "TST-4"]) stub.fire("issue.ready", ready(key))
    expect(runs.map(r => r.trigger)).toEqual([ready("TST-1"), ready("TST-2")])

    runs[0]!.finish()
    await settle()
    expect(runs.map(r => r.trigger)).toEqual([ready("TST-1"), ready("TST-2"), ready("TST-3")])

    runs[1]!.finish()
    runs[2]!.finish()
    await settle()
    expect(runs).toHaveLength(4)
    await watcher.stop()
  })

  it("hands an event for a switched-off Flow back as not started, so it starts its Run when offered again once the Flow is on", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    let on = false
    const watcher = new Watcher({ flows: [flow("a")], adapters: { stub: stub.adapter }, start, enabled: () => on, print: () => {} })
    await watcher.start()
    const fire = stub.watchers[0]!.fire

    expect(await fire(ready("TST-1"))).toBe(NOT_STARTED)
    expect(runs).toHaveLength(0)

    on = true
    void fire(ready("TST-1"))
    expect(runs.map(r => r.trigger)).toEqual([ready("TST-1")])
    await watcher.stop()
  })

  it("gives a queue trigger nothing for an event while its Flow is off, as a queue offers again what it wasn't given and reads a Run's end as worked", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [flow("q", "issue.queue")], adapters: { stub: stub.adapter }, start, enabled: () => false, print: () => {} })
    await watcher.start()

    expect(stub.watchers[0]!.fire(ready("TST-1"))).toBeUndefined()
    expect(runs).toHaveLength(0)
    await watcher.stop()
  })

  it("lets another Flow start a ticket that a switched-off Flow holds in its queue", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const off = new Set<string>()
    const other = Flow.parse({ ...flow("b", "issue.labelled") })
    const watcher = new Watcher({ flows: [limited(1), other], adapters: { stub: stub.adapter }, start, enabled: id => !off.has(id), print: () => {} })
    await watcher.start()

    stub.fire("issue.ready", ready("TST-1"))
    stub.fire("issue.ready", ready("TST-2"))
    off.add("a")
    stub.fire("issue.labelled", ready("TST-2"))
    expect(runs.map(r => [r.flowId, r.trigger])).toEqual([["a", ready("TST-1")], ["b", ready("TST-2")]])
    await watcher.stop()
  })

  it("keeps a Flow off and the watcher going when its switch can't be read, and starts its queue once a read succeeds", async () => {
    vi.useFakeTimers()
    try {
      const stub = stubAdapter()
      const { runs, start } = stubRuns()
      const lines: string[] = []
      let state: boolean | "broken" = true
      const enabled = () => {
        if (state === "broken") throw new Error("database is locked")
        return state
      }
      const watcher = new Watcher({ flows: [limited(1)], adapters: { stub: stub.adapter }, start, enabled, switchPollMs: 1000, print: l => lines.push(l) })
      await watcher.start()
      const fire = stub.watchers[0]!.fire

      fire(ready("TST-1"))
      void fire(ready("TST-2"))
      state = false
      runs[0]!.finish()
      await vi.advanceTimersByTimeAsync(0)
      state = "broken"
      await vi.advanceTimersByTimeAsync(2000)
      expect(runs).toHaveLength(1)
      expect(lines.filter(l => l.includes("could not read"))).toEqual(["a: could not read its switch (database is locked), so it stays off"])

      state = true
      await vi.advanceTimersByTimeAsync(1000)
      expect(runs.map(r => r.trigger)).toEqual([ready("TST-1"), ready("TST-2")])
      await watcher.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps going when neither its switch nor its log can be read, printing what it couldn't keep", async () => {
    vi.useFakeTimers()
    try {
      const stub = stubAdapter()
      const { runs, start } = stubRuns()
      const lines: string[] = []
      let broken = false
      let on = true
      const enabled = () => {
        if (broken) throw new Error("database is locked")
        return on
      }
      const record = () => {
        if (broken) throw new Error("database is locked")
      }
      const watcher = new Watcher({ flows: [limited(1)], adapters: { stub: stub.adapter }, start, enabled, record, switchPollMs: 1000, print: l => lines.push(l) })
      await watcher.start()
      const fire = stub.watchers[0]!.fire

      fire(ready("TST-1"))
      void fire(ready("TST-2"))
      on = false
      broken = true
      runs[0]!.finish()
      await vi.advanceTimersByTimeAsync(3000)
      expect(runs).toHaveLength(1)
      expect(lines).toContain("a: could not read its switch (database is locked), so it stays off")

      broken = false
      on = true
      await vi.advanceTimersByTimeAsync(1000)
      expect(runs.map(r => r.trigger)).toEqual([ready("TST-1"), ready("TST-2")])
      await watcher.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps the rest of a queue held when its Flow is switched off while the queue is starting", async () => {
    vi.useFakeTimers()
    try {
      const stub = stubAdapter()
      const { runs, start: startRun } = stubRuns()
      let on = true
      // Switching off as TST-3 starts stands in for a person switching it off mid-drain.
      const start: StartRun = (flow, trigger, signal) => {
        if ((trigger as ReturnType<typeof ready>).issue.key === "TST-3") on = false
        return startRun(flow, trigger, signal)
      }
      const watcher = new Watcher({ flows: [limited(2)], adapters: { stub: stub.adapter }, start, enabled: () => on, switchPollMs: 1000, print: () => {} })
      await watcher.start()
      const fire = stub.watchers[0]!.fire

      for (const key of ["TST-1", "TST-2", "TST-3", "TST-4"]) void fire(ready(key))
      on = false
      runs[0]!.finish()
      runs[1]!.finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(runs).toHaveLength(2)

      on = true
      await vi.advanceTimersByTimeAsync(1000)
      expect(runs.map(r => r.trigger)).toEqual([ready("TST-1"), ready("TST-2"), ready("TST-3")])

      on = true
      await vi.advanceTimersByTimeAsync(1000)
      expect(runs.map(r => r.trigger)).toEqual([ready("TST-1"), ready("TST-2"), ready("TST-3"), ready("TST-4")])
      await watcher.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("holds a switched-off Flow's queued runs until it is on again", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    let on = true
    const watcher = new Watcher({ flows: [limited(1)], adapters: { stub: stub.adapter }, start, enabled: () => on, print: () => {} })
    await watcher.start()
    const fire = stub.watchers[0]!.fire

    fire(ready("TST-1"))
    void fire(ready("TST-2"))
    on = false
    void fire(ready("TST-3"))
    runs[0]!.finish()
    await settle()
    expect(runs).toHaveLength(1)

    on = true
    fire(ready("TST-4"))
    await settle()
    expect(runs.map(r => r.trigger)).toEqual([ready("TST-1"), ready("TST-2")])
    await watcher.stop()
  })

  it("starts a run queued before its Flow was switched off ahead of a new event, once it is on again", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const lines: string[] = []
    let on = true
    const watcher = new Watcher({ flows: [limited(1)], adapters: { stub: stub.adapter }, start, enabled: () => on, print: l => lines.push(l) })
    await watcher.start()
    const fire = stub.watchers[0]!.fire

    fire(ready("TST-1"))
    void fire(ready("TST-2"))
    on = false
    runs[0]!.finish()
    await settle()
    expect(runs).toHaveLength(1)
    expect(lines.filter(l => l.includes("switched off"))).toEqual(["a is switched off, so its triggers start no Runs"])

    on = true
    fire(ready("TST-3"))
    await settle()
    expect(runs.map(r => r.trigger)).toEqual([ready("TST-1"), ready("TST-2")])
    await watcher.stop()
  })

  it("starts a held queued run once its Flow is on again, with no new event", async () => {
    vi.useFakeTimers()
    try {
      const stub = stubAdapter()
      const { runs, start } = stubRuns()
      let on = true
      const watcher = new Watcher({ flows: [limited(1)], adapters: { stub: stub.adapter }, start, enabled: () => on, switchPollMs: 1000, print: () => {} })
      await watcher.start()
      const fire = stub.watchers[0]!.fire

      fire(ready("TST-1"))
      void fire(ready("TST-2"))
      on = false
      runs[0]!.finish()
      await vi.advanceTimersByTimeAsync(3000)
      expect(runs).toHaveLength(1)

      on = true
      await vi.advanceTimersByTimeAsync(1000)
      expect(runs.map(r => r.trigger)).toEqual([ready("TST-1"), ready("TST-2")])
      await watcher.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("gives a waiting run's end when it has run, and doesn't queue the same ticket twice", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [limited(1)], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()
    const fire = stub.watchers[0]!.fire

    fire(ready("TST-1"))
    let ended = false
    const waiting = fire(ready("TST-2"))!.then(() => void (ended = true))
    expect(fire(ready("TST-2"))).toBeUndefined()

    runs[0]!.finish()
    await settle()
    expect(ended).toBe(false)
    runs[1]!.finish()
    await waiting
    expect(ended).toBe(true)
    await watcher.stop()
  })

  it("hands back the runs still waiting when the watcher stops", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [limited(1)], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()
    stub.watchers[0]!.fire(ready("TST-1"))
    const waiting = stub.watchers[0]!.fire(ready("TST-2"))

    await watcher.stop()

    expect(await waiting).toBe(NOT_STARTED)
    expect(runs).toHaveLength(1)
  })

  it("counts each Flow's runs on their own, and leaves a Flow without a limit alone", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [limited(1), flow("b", "issue.labelled")], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()

    stub.fire("issue.ready", ready("TST-1"))
    stub.fire("issue.ready", ready("TST-2"))
    for (const key of ["TST-3", "TST-4", "TST-5"]) stub.fire("issue.labelled", ready(key))

    expect(runs.map(r => r.flowId)).toEqual(["a", "b", "b", "b"])
    await watcher.stop()
  })
})

describe("a trigger's overlap", () => {
  const overlapping = (overlap?: string, maxRuns?: number) => {
    const base = flow("a")
    return Flow.parse({
      ...base,
      policy: { budgetUsd: 1, ...(maxRuns ? { maxRuns } : {}) },
      nodes: base.nodes.map(n => (n.id === "start" ? { ...n, ...(overlap ? { overlap } : {}) } : n)),
    })
  }
  const event = (key: string, n: number) => ({ issue: { key, title: key }, comment: n })

  it("skips an event for a busy ticket by default and with skip, as before", async () => {
    for (const overlap of [undefined, "skip"]) {
      const stub = stubAdapter()
      const { runs, start } = stubRuns()
      const lines: string[] = []
      const watcher = new Watcher({ flows: [overlapping(overlap)], adapters: { stub: stub.adapter }, start, print: l => lines.push(l) })
      await watcher.start()
      const fire = stub.watchers[0]!.fire
      fire(event("TST-1", 1))
      expect(fire(event("TST-1", 2))).toBeUndefined()
      expect(lines.at(-1)).toBe("TST-1: run run-1 (a) is still going, so a does not start")
      runs[0]!.finish()
      await settle()
      expect(runs).toHaveLength(1)
      await watcher.stop()
    }
  })

  it("with queueLatest, starts exactly one more run, from the newest event, once the ticket's run ends", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const lines: string[] = []
    const watcher = new Watcher({ flows: [overlapping("queueLatest")], adapters: { stub: stub.adapter }, start, print: l => lines.push(l) })
    await watcher.start()
    const fire = stub.watchers[0]!.fire

    fire(event("TST-1", 1))
    const before = lines.length
    const second = fire(event("TST-1", 2))
    const third = fire(event("TST-1", 3))
    expect(second).toBeInstanceOf(Promise)
    expect(third).toBeInstanceOf(Promise)
    expect(runs).toHaveLength(1)
    // The replaced event counts as handled, so its trigger doesn't offer it again.
    expect(await second).toBeUndefined()
    expect(lines.slice(before)).toEqual([
      "TST-1: run run-1 (a) is still going, so a runs next from the newest event",
      "TST-1: run run-1 (a) is still going, so a runs next from the newest event, in place of an older one",
    ])

    let ended = false
    void third!.then(() => (ended = true))
    runs[0]!.finish()
    await settle()
    expect(runs.map(r => r.trigger)).toEqual([event("TST-1", 1), event("TST-1", 3)])
    expect(ended).toBe(false)
    runs[1]!.finish()
    await settle()
    expect(ended).toBe(true)
    expect(runs).toHaveLength(2)
    await watcher.stop()
  })

  it("with queueLatest, runs a cron trigger once after a long run, however many ticks came", async () => {
    const jobs: (() => void)[] = []
    const schedule = (_: string, tick: () => void) => (jobs.push(tick), { stop: () => {}, next: () => null })
    const { runs, start } = stubRuns()
    const daily = Flow.parse({
      id: "daily", name: "daily", version: 1, policy: { budgetUsd: 1 },
      nodes: [{ id: "noon", type: "trigger", label: "Noon", source: "cron", cron: "0 12 * * *", overlap: "queueLatest", ...at }],
      edges: [],
    })
    const watcher = new Watcher({ flows: [daily], adapters: {}, start, schedule, print: () => {} })
    await watcher.start()
    for (let i = 0; i < 4; i++) jobs[0]!()
    expect(runs).toHaveLength(1)
    runs[0]!.finish()
    await settle()
    expect(runs).toHaveLength(2)
    runs[1]!.finish()
    await settle()
    expect(runs).toHaveLength(2)
    await watcher.stop()
  })

  it("with queueLatest, still waits for room under maxRuns once the ticket is free", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [overlapping("queueLatest", 1)], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()
    const fire = stub.watchers[0]!.fire

    fire(event("TST-1", 1))
    fire(event("TST-2", 1))
    fire(event("TST-1", 2))
    expect(runs).toHaveLength(1)

    runs[0]!.finish()
    await settle()
    // TST-2 had waited for room first, so it takes it; TST-1's newer event waits its turn.
    expect(runs.map(r => r.trigger)).toEqual([event("TST-1", 1), event("TST-2", 1)])
    runs[1]!.finish()
    await settle()
    expect(runs.map(r => r.trigger)).toEqual([event("TST-1", 1), event("TST-2", 1), event("TST-1", 2)])
    await watcher.stop()
  })

  it("with queueLatest on two Flows, runs each one's kept event for the ticket, one after the other", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const keeps = (id: string, ev: string) => {
      const f = flow(id, ev)
      return Flow.parse({ ...f, nodes: f.nodes.map(n => (n.id === "start" ? { ...n, overlap: "queueLatest" } : n)) })
    }
    const watcher = new Watcher({ flows: [flow("build"), keeps("a", "issue.labelled"), keeps("b", "issue.labelled")], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()

    stub.fire("issue.ready", event("TST-1", 1))
    const kept = stub.watchers.filter(w => w.event === "issue.labelled").map(w => w.fire(event("TST-1", 2)))
    expect(runs).toHaveLength(1)

    runs[0]!.finish()
    await settle()
    expect(runs.map(r => r.flowId)).toEqual(["build", "a"])
    runs[1]!.finish()
    await settle()
    expect(runs.map(r => r.flowId)).toEqual(["build", "a", "b"])
    runs[2]!.finish()
    expect(await Promise.all(kept)).not.toContain(NOT_STARTED)
    await watcher.stop()
  })

  it("hands back a queueLatest event still waiting when the watcher stops", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [overlapping("queueLatest")], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()
    stub.watchers[0]!.fire(event("TST-1", 1))
    const waiting = stub.watchers[0]!.fire(event("TST-1", 2))
    await watcher.stop()
    expect(await waiting).toBe(NOT_STARTED)
    expect(runs).toHaveLength(1)
  })

  it("with cancelRunning, stops the ticket's run as fl0 stop does, then starts one from the new event", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const lines: string[] = []
    const stopped: { runId: string; reason: string }[] = []
    let endStopped!: () => void
    // Like HumanWaits.stop: records the stop, and the run ends a little later.
    const stop = async (runId: string, reason: string) => {
      stopped.push({ runId, reason })
      endStopped = () => runs.find(r => r.runId === runId)!.finish()
    }
    const watcher = new Watcher({ flows: [overlapping("cancelRunning")], adapters: { stub: stub.adapter }, start, stop, print: l => lines.push(l) })
    await watcher.start()
    const fire = stub.watchers[0]!.fire

    fire(event("TST-1", 1))
    const before = lines.length
    const next = fire(event("TST-1", 2))
    expect(next).toBeInstanceOf(Promise)
    expect(stopped).toEqual([{ runId: "run-1", reason: "replaced by a newer event (a/start)" }])
    expect(lines.slice(before)).toEqual(["TST-1: stopping run run-1 (a) so a starts from the new event"])
    await settle()
    expect(runs).toHaveLength(1)

    endStopped()
    await settle()
    expect(runs.map(r => r.trigger)).toEqual([event("TST-1", 1), event("TST-1", 2)])
    await watcher.stop()
  })

  it("with cancelRunning, starts from the newest of several events while the stop is pending, stopping the run once", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const stopped: string[] = []
    const watcher = new Watcher({ flows: [overlapping("cancelRunning")], adapters: { stub: stub.adapter }, start, stop: async id => void stopped.push(id), print: () => {} })
    await watcher.start()
    const fire = stub.watchers[0]!.fire
    fire(event("TST-1", 1))
    fire(event("TST-1", 2))
    fire(event("TST-1", 3))
    expect(stopped).toEqual(["run-1"])
    runs[0]!.finish()
    await settle()
    expect(runs.map(r => r.trigger)).toEqual([event("TST-1", 1), event("TST-1", 3)])
    await watcher.stop()
  })

  it("with cancelRunning, never stops another Flow's run on the ticket, and keeps the event for after it instead", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const lines: string[] = []
    const stopped: string[] = []
    const builder = flow("build")
    const other = Flow.parse({ ...flow("b", "issue.labelled"), nodes: flow("b", "issue.labelled").nodes.map(n => (n.id === "start" ? { ...n, overlap: "cancelRunning" } : n)) })
    const watcher = new Watcher({ flows: [builder, other], adapters: { stub: stub.adapter }, start, stop: async id => void stopped.push(id), print: l => lines.push(l) })
    await watcher.start()

    stub.fire("issue.ready", event("TST-1", 1))
    stub.fire("issue.labelled", event("TST-1", 2))
    expect(stopped).toEqual([])
    expect(runs[0]!.signal.aborted).toBe(false)
    expect(lines.at(-1)).toBe("TST-1: run run-1 (build) is another Flow's, so b runs next from the newest event rather than stopping it")

    runs[0]!.finish()
    await settle()
    expect(runs.map(r => [r.flowId, r.trigger])).toEqual([["build", event("TST-1", 1)], ["b", event("TST-1", 2)]])
    await watcher.stop()
  })

  it("with cancelRunning and no stop given, aborts the run's own signal", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const watcher = new Watcher({ flows: [overlapping("cancelRunning")], adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()
    stub.watchers[0]!.fire(event("TST-1", 1))
    stub.watchers[0]!.fire(event("TST-1", 2))
    expect(runs[0]!.signal.aborted).toBe(true)
    await settle()
    expect(runs.map(r => r.trigger)).toEqual([event("TST-1", 1), event("TST-1", 2)])
    await watcher.stop()
  })
})

describe("a trigger's memory", () => {
  it("is handed to each trigger under its own scope", async () => {
    const stub = stubAdapter()
    const scopes: string[] = []
    const watcher = new Watcher({
      flows: [flow("a"), flow("b")], adapters: { stub: stub.adapter }, start: stubRuns().start, print: () => {},
      memory: scope => (scopes.push(scope), processMemory()),
    })
    await watcher.start()

    expect(stub.watchers.every(w => w.memory)).toBe(true)
    expect(new Set(scopes).size).toBe(2)
    expect(scopes[0]).toMatch(/^a\/start\/stub\/issue\.ready\//)
    await watcher.stop()
  })

  it("has a new scope when the trigger's config changes, whatever order its keys are in", () => {
    const scope = (config: unknown) => memoryScope("a", "start", "github", "pr.review", config)

    expect(scope({ repo: "acme/widgets", states: ["APPROVED"] })).toBe(scope({ states: ["APPROVED"], repo: "acme/widgets" }))
    expect(scope({ repo: "acme/widgets" })).not.toBe(scope({ repo: "acme/gadgets" }))
  })
})

describe("a Flow changed while watching", () => {
  // The Flow with an End each trigger leads to, so it validates as a saved file must.
  const withEnd = (f: Flow) => Flow.parse({
    ...f,
    nodes: [...f.nodes, { id: "done", type: "end", label: "Done", ...at }],
    edges: f.nodes.filter(n => n.type === "trigger").map(n => ({ id: `${n.id}-done`, from: { node: n.id, port: "out" }, to: { node: "done", port: "in" } })),
  })

  // A Flows folder of the test's own, written as the canvas or a git pull would.
  function flowsFolder(...flows: Flow[]) {
    const dir = mkdtempSync(join(tmpdir(), "fl0-watch-reload-"))
    const write = (f: Flow) => writeFileSync(join(dir, `${f.id}.json`), formatFlow(withEnd(f)))
    flows.forEach(write)

    return { dir, folder: new FlowFolder(dir), write, remove: (id: string) => rmSync(join(dir, `${id}.json`)), raw: (id: string, text: string) => writeFileSync(join(dir, `${id}.json`), text) }
  }
  const example = (version = 1, config: Record<string, string> = { project: "TST" }, extra: object = {}) =>
    Flow.parse({ ...flow("example-flow", "issue.ready", config), version, ...extra })
  function stubSchedule() {
    const jobs: { cron: string; tick: () => void; stopped: boolean }[] = []
    const schedule = (cron: string, tick: () => void) => {
      const job = { cron, tick, stopped: false }
      jobs.push(job)

      return { stop: () => void (job.stopped = true), next: () => new Date("2026-12-10T12:00:00Z") }
    }

    return { jobs, schedule }
  }

  it("starts the next run on the Flow as saved, without a restart", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const lines: string[] = []
    const { folder } = flowsFolder(example())
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: l => lines.push(l) })
    await watcher.start()

    const saved = await folder.save("example-flow", { ...withEnd(example()), nodes: withEnd(example()).nodes.map(n => (n.id === "manual" ? { ...n, label: "Changed" } : n)) })
    expect(saved.ok).toBe(true)
    await watcher.reload()
    stub.fire("issue.ready", ready("TST-1"))

    expect(runs[0]!.flow.version).toBe(2)
    expect(runs[0]!.flow.nodes.find(n => n.id === "manual")!.label).toBe("Changed")
    expect(lines.at(-2)).toBe("example-flow: now v2 (triggers unchanged)")
    expect(stub.watchers.filter(w => !w.stopped)).toHaveLength(1)
    await watcher.stop()
  })

  it("disarms a Flow's triggers when it is saved as a Subflow", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const { folder, write } = flowsFolder(example())
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()

    write(Flow.parse({ id: "example-flow", name: "example-flow", version: 2, kind: "subflow", policy: { budgetUsd: 1 }, nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }], edges: [] }))
    await watcher.reload()
    stub.fire("issue.ready", ready("TST-1"))

    expect(runs).toEqual([])
    expect(stub.watchers.filter(w => !w.stopped)).toEqual([])
    await watcher.stop()
  })

  it("leaves a run that started before the save on its version", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const { folder, write } = flowsFolder(example())
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()

    stub.fire("issue.ready", ready("TST-1"))
    write(example(2))
    await watcher.reload()
    stub.fire("issue.ready", ready("TST-2"))
    runs[0]!.finish()
    await settle()

    expect(runs.map(r => r.flow.version)).toEqual([1, 2])
    await watcher.stop()
  })

  it("moves a cron trigger to its new schedule, saying what changed", async () => {
    const cron = (expr: string, version: number) => Flow.parse({
      id: "example-cron", name: "example-cron", version, policy: { budgetUsd: 1 },
      nodes: [{ id: "tick", type: "trigger", label: "Tick", source: "cron", cron: expr, ...at }],
      edges: [],
    })
    const { jobs, schedule } = stubSchedule()
    const { runs, start } = stubRuns()
    const lines: string[] = []
    const { folder, write } = flowsFolder(cron("0 * * * *", 1))
    const watcher = new Watcher({ source: folder, adapters: {}, start, schedule, print: l => lines.push(l) })
    await watcher.start()

    write(cron("*/5 * * * *", 2))
    await watcher.reload()

    expect(jobs.map(j => [j.cron, j.stopped])).toEqual([["0 * * * *", true], ["*/5 * * * *", false]])
    expect(lines).toContain(`example-cron: now v2 (tick: cron "0 * * * *" → cron "*/5 * * * *")`)
    jobs[1]!.tick()
    expect(runs[0]!.trigger).toMatchObject({ cron: "*/5 * * * *" })
    await watcher.stop()
  })

  it("hands a trigger that carries its memory the same memory when its config changes, and others a new one", async () => {
    const stub = stubAdapter()
    const scopes: string[] = []
    const queueFlow = (concurrency: string, version: number) =>
      Flow.parse({ ...flow("example-queue", "issue.queue", { project: "TST", concurrency }), version })
    const { folder, write } = flowsFolder(queueFlow("1", 1), example())
    const watcher = new Watcher({
      source: folder, adapters: { stub: stub.adapter }, start: stubRuns().start, print: () => {},
      memory: scope => (scopes.push(scope), processMemory()),
    })
    await watcher.start()
    const queue = () => stub.watchers.filter(w => w.event === "issue.queue")
    queue()[0]!.memory!.add(["TST-1"])

    write(queueFlow("2", 2))
    write(example(2, { project: "OTHER" }))
    await watcher.reload()

    expect(queue().map(w => w.stopped)).toEqual([true, false])
    expect(queue()[1]!.memory!.has("TST-1")).toBe(true)
    const ready = stub.watchers.filter(w => w.event === "issue.ready")
    expect(ready[1]!.memory).not.toBe(ready[0]!.memory)
    await watcher.stop()
  })

  it("watches a Flow file added while it runs, and drops one deleted, letting its runs finish", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const lines: string[] = []
    const { folder, write, remove } = flowsFolder(Flow.parse({ ...example(), policy: { budgetUsd: 1, maxRuns: 1 } }))
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: l => lines.push(l) })
    await watcher.start()

    write(flow("example-added", "issue.labelled"))
    await watcher.reload()
    expect(lines).toContain("watching example-added@v1/start (stub issue.labelled)")
    stub.fire("issue.labelled", ready("TST-9"))
    expect(runs.map(r => r.flowId)).toEqual(["example-added"])

    stub.fire("issue.ready", ready("TST-1"))
    const waiting = stub.watchers[0]!.fire(ready("TST-2"))
    remove("example-flow")
    await watcher.reload()

    expect(lines).toContain("example-flow removed; no longer watched (1 run going carries on)")
    expect(await waiting).toBe(NOT_STARTED)
    expect(stub.watchers[0]!.stopped).toBe(true)
    expect(runs[1]!.signal.aborted).toBe(false)
    runs[1]!.finish()
    await settle()
    await watcher.stop()
  })

  it("reports a save that does not validate once, and goes on with the last version that did", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const lines: string[] = []
    const { folder, write, raw } = flowsFolder(example())
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: l => lines.push(l) })
    await watcher.start()

    raw("example-flow", "{ not json")
    await watcher.reload()
    await watcher.reload()
    raw("example-flow", JSON.stringify({ ...example(2), policy: { budgetUsd: "lots" } }))
    await watcher.reload()
    await watcher.reload()
    stub.fire("issue.ready", ready("TST-1"))

    const bad = lines.filter(l => l.startsWith("✗ example-flow"))
    expect(bad).toHaveLength(2)
    expect(bad[0]).toMatch(/^✗ example-flow on disk does not validate \(.*not valid JSON.*\); still using v1$/)
    expect(runs[0]!.flow.version).toBe(1)

    write(example(3))
    await watcher.reload()
    stub.fire("issue.ready", ready("TST-2"))
    expect(runs[1]!.flow.version).toBe(3)
    await watcher.stop()
  })

  it("reads maxRuns from the newest version", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const limited = (max: number, version: number) => Flow.parse({ ...example(version), policy: { budgetUsd: 1, maxRuns: max } })
    const { folder, write } = flowsFolder(limited(2, 1))
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()

    write(limited(1, 2))
    await watcher.reload()
    stub.fire("issue.ready", ready("TST-1"))
    stub.fire("issue.ready", ready("TST-2"))
    expect(runs).toHaveLength(1)
    await watcher.stop()
  })

  it("starts waiting runs when the newest version raises maxRuns", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const limited = (max: number, version: number) => Flow.parse({ ...example(version), policy: { budgetUsd: 1, maxRuns: max } })
    const { folder, write } = flowsFolder(limited(1, 1))
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()
    stub.fire("issue.ready", ready("TST-1"))
    stub.fire("issue.ready", ready("TST-2"))
    expect(runs).toHaveLength(1)

    write(limited(2, 2))
    await watcher.reload()
    expect(runs.map(r => r.flow.version)).toEqual([1, 2])
    await watcher.stop()
  })

  it("starts nothing from a trigger it has replaced, even if it fires late", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const { folder, write } = flowsFolder(example())
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()

    write(example(2, { project: "OTHER" }))
    await watcher.reload()
    expect(stub.watchers[0]!.fire(ready("TST-1"))).toBeUndefined()
    expect(runs).toHaveLength(0)
    await watcher.stop()
  })

  it("is told by the folder when a Flow file changes", async () => {
    const { folder, write } = flowsFolder(example())
    let seen = false
    const changed = new Promise<void>(resolve => {
      const stop = folder.onChange(() => (stop(), seen = true, resolve()), undefined, 10)
    })
    // A watcher still starting under load can miss one save, so the test saves again until it is told.
    for (let i = 0; i < 100 && !seen; i++) {
      write(example(2))
      await Promise.race([changed, new Promise(r => setTimeout(r, 250))])
    }
    await changed
  })

  it("starts a run on the file as saved even before it has noticed the save", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const lines: string[] = []
    const { folder, write, raw } = flowsFolder(example())
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: l => lines.push(l) })
    await watcher.start()

    write(example(2))
    stub.fire("issue.ready", ready("TST-1"))
    raw("example-flow", "{ not json")
    stub.fire("issue.ready", ready("TST-2"))

    expect(runs.map(r => r.flow.version)).toEqual([2, 2])
    expect(lines.filter(l => l.startsWith("✗ example-flow"))).toHaveLength(1)
    await watcher.stop()
  })

  it("starts no run on a save whose trigger its adapter refuses, even before the reload", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const { folder, write } = flowsFolder(example())
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()

    write(example(2, { project: "TST", intervalSec: "not a number" }))
    stub.fire("issue.ready", ready("TST-1"))

    expect(runs.map(r => r.flow.version)).toEqual([1])
    await watcher.stop()
  })

  it("starts nothing for a Flow whose file is deleted, even before the reload", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const { folder, remove } = flowsFolder(example())
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()

    remove("example-flow")
    stub.fire("issue.ready", ready("TST-1"))

    expect(runs).toHaveLength(0)
    await watcher.stop()
  })

  it("reads maxRuns from the file when a waiting run would start", async () => {
    const stub = stubAdapter()
    const { runs, start } = stubRuns()
    const limited = (max: number, version: number) => Flow.parse({ ...example(version), policy: { budgetUsd: 1, maxRuns: max } })
    const { folder, write } = flowsFolder(limited(2, 1))
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start, print: () => {} })
    await watcher.start()
    for (const key of ["TST-1", "TST-2", "TST-3"]) stub.fire("issue.ready", ready(key))
    expect(runs).toHaveLength(2)

    write(limited(1, 2))
    runs[0]!.finish()
    await settle()

    expect(runs).toHaveLength(2)
    await watcher.stop()
  })

  it("does not watch a file whose Flow has another id, and says so once", async () => {
    const stub = stubAdapter()
    const lines: string[] = []
    const { folder, raw } = flowsFolder(example())
    raw("example-other", formatFlow(withEnd(Flow.parse({ ...flow("example-named", "issue.labelled"), version: 1 }))))
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start: stubRuns().start, print: l => lines.push(l) })
    await watcher.start()
    await watcher.reload()

    expect(lines.filter(l => l.includes("example-other"))).toEqual([`✗ example-other.json holds Flow "example-named", so it is not watched`])
    expect(stub.watchers.map(w => w.event)).toEqual(["issue.ready"])
    await watcher.stop()
  })

  it("takes a save on its own, with no reload asked for", async () => {
    const stub = stubAdapter()
    const lines: string[] = []
    const { folder, write } = flowsFolder(example())
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start: stubRuns().start, print: l => lines.push(l) })
    await watcher.start()

    // A watcher still starting under load can miss one save, so the test saves again until it is told.
    for (let i = 0; i < 100 && !lines.some(l => l.startsWith("example-flow: now v2")); i++) {
      if (i % 10 === 0) write(example(2, { project: "OTHER" }))
      await new Promise(r => setTimeout(r, 50))
    }

    expect(lines.find(l => l.startsWith("example-flow: now v2"))).toMatch(/project=TST.*→.*project=OTHER/)
    await watcher.stop()
  })

  it("keeps a Flow's triggers when recording its new version fails", async () => {
    const stub = stubAdapter()
    const lines: string[] = []
    const { folder, write } = flowsFolder(example())
    let fail = false
    const seen = () => {
      if (fail) throw new Error("database is locked")
    }
    const watcher = new Watcher({ source: folder, adapters: { stub: stub.adapter }, start: stubRuns().start, seen, print: l => lines.push(l) })
    await watcher.start()

    fail = true
    write(example(2, { project: "OTHER" }))
    await watcher.reload()

    expect(stub.watchers.map(w => w.stopped)).toEqual([true, false])
    expect(lines).toContain("example-flow: could not record v2 in its history: database is locked")
    await watcher.stop()
  })

  it("reads the files again on an interval when it cannot watch their folder", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "fl0-watch-reload-")), "not-yet")
    const warned: string[] = []
    const changed = new Promise<void>(resolve => {
      const stop = new FlowFolder(dir).onChange(() => (stop(), resolve()), l => warned.push(l), 10, 20)
    })
    await changed
    expect(warned).toEqual([expect.stringMatching(/^cannot watch .*not-yet .*; reading it again every 0.02s$/)])
  })
})
