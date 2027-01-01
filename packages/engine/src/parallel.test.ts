import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow, type FlowNode } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine, LetGo } from "./engine.ts"
import { MemoryEventLog } from "./events.ts"
import type { Executor, NodeResult } from "./executor.ts"
import { basicExecutors } from "./executors/basic.ts"
import { RunState } from "./state.ts"
import { AgentSlots } from "./slots.ts"
import { SharedFolder } from "./workspaces.ts"

const at = { x: 0, y: 0 }
const start = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
const agent = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "agent", label: id, prompt: "go", output: {}, ...at, ...extra })
const script = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "script", label: id, cmd: ["true"], ...at, ...extra })
const end = (id: string) => ({ id, type: "end", label: id, ...at })
const edge = (from: string, to: string, extra: Record<string, unknown> = {}) => ({ id: `${from}-${to}`, from: { node: from, port: "out" }, to: { node: to, port: "in" }, ...extra })

const flow = (nodes: unknown[], edges: unknown[], policy: Record<string, unknown> = {}) =>
  Flow.parse({ id: "test", name: "Test", version: 1, policy: { budgetUsd: 50, ...policy }, nodes, edges })

// Lets queued microtasks and timers run, so the engine gets as far as it can.
const settle = () => new Promise(resolve => setTimeout(resolve, 5))

// An executor whose nodes run until the test releases them, or the run's signal aborts them.
function held() {
  const started: string[] = []
  const finished: string[] = []
  const offers: number[] = []
  const releases = new Map<string, (result: NodeResult) => void>()
  let now = 0
  let peak = 0

  const executor = {
    run: (node: FlowNode, ctx: { remainingUsd: number }, signal: AbortSignal) =>
      new Promise<NodeResult>(resolve => {
        started.push(node.id)
        offers.push(ctx.remainingUsd)
        peak = Math.max(peak, ++now)
        const done = (result: NodeResult) => {
          now--
          finished.push(node.id)
          releases.delete(node.id)
          resolve(result)
        }
        releases.set(node.id, done)
        signal.addEventListener("abort", () => releases.has(node.id) && done({ kind: "failed", reason: "killed" }), { once: true })
      }),
  }
  const release = (id: string, result: NodeResult = { kind: "finished", output: id }) => releases.get(id)!(result)

  return { executor, started, finished, offers, release, peak: () => peak }
}

describe("Engine running ready Nodes in parallel", () => {
  let log: MemoryEventLog
  let workspaces: SharedFolder

  beforeEach(() => {
    log = new MemoryEventLog()
    workspaces = new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-parallel-")))
  })

  const engineWith = (h: ReturnType<typeof held>) =>
    new Engine({ log, workspaces, executors: { ...basicExecutors, agent: h.executor as Executor<"agent">, script: h.executor as Executor<"script"> } })
  const kinds = (runId: string) => log.read(runId).map(e => ("nodeId" in e ? `${e.kind} ${e.nodeId}` : e.kind))
  const reviewers = (policy: Record<string, unknown> = {}) =>
    flow(
      [start, agent("r1"), agent("r2"), agent("r3"), script("join", { join: "all" }), end("done")],
      [edge("start", "r1"), edge("start", "r2"), edge("start", "r3"), edge("r1", "join"), edge("r2", "join"), edge("r3", "join"), edge("join", "done")],
      policy,
    )

  it("runs two reviewer agents side by side, holds a third for a slot, and joins them", async () => {
    const h = held()
    const engine = engineWith(h)
    const runId = engine.start(reviewers(), {})
    const outcome = engine.run(runId)

    await settle()
    expect(h.started).toEqual(["r1", "r2"])
    expect(h.finished).toEqual([])

    h.release("r1")
    await settle()
    expect(h.started).toEqual(["r1", "r2", "r3"])

    h.release("r3")
    await settle()
    expect(h.started).toEqual(["r1", "r2", "r3"])

    h.release("r2")
    await settle()
    expect(h.started).toEqual(["r1", "r2", "r3", "join"])
    h.release("join")

    expect(await outcome).toEqual({ status: "succeeded", reason: undefined })
    expect(h.started.filter(id => id === "join")).toHaveLength(1)
    expect(h.peak()).toBe(2)
  })

  it("starts every ready script Node at once: the cap counts agent Nodes only", async () => {
    const h = held()
    const engine = engineWith(h)
    const f = flow(
      [start, script("a"), script("b"), script("c"), agent("r1"), agent("r2"), agent("r3")],
      ["a", "b", "c", "r1", "r2", "r3"].map(id => edge("start", id)),
    )
    const outcome = engine.run(engine.start(f, {}))

    await settle()
    expect(h.started).toEqual(["a", "b", "c", "r1", "r2"])

    for (const id of ["a", "b", "c", "r1", "r2"]) h.release(id)
    await settle()
    h.release("r3")
    expect((await outcome).status).toBe("succeeded")
  })

  it("runs agent Nodes one at a time when policy.maxAgents is 1", async () => {
    const h = held()
    const engine = engineWith(h)
    const outcome = engine.run(engine.start(reviewers({ maxAgents: 1 }), {}))

    for (const id of ["r1", "r2", "r3", "join"]) {
      await settle()
      expect(h.started.at(-1)).toBe(id)
      h.release(id)
    }

    expect((await outcome).status).toBe("succeeded")
    expect(h.peak()).toBe(1)
  })

  it("stops a failed Node's sibling and finishes the run once, after the sibling's last event", async () => {
    const h = held()
    const engine = engineWith(h)
    const runId = engine.start(flow([start, agent("r1"), agent("r2")], [edge("start", "r1"), edge("start", "r2")]), {})
    const outcome = engine.run(runId)

    await settle()
    h.release("r1", { kind: "failed", reason: "broke" })

    expect(await outcome).toEqual({ status: "failed", reason: "r1: broke" })
    expect(kinds(runId).slice(-3)).toEqual(["node.failed r1", "node.failed r2", "run.finished"])
    expect(kinds(runId).filter(k => k === "run.finished")).toHaveLength(1)
  })

  it("takes the run's error edge once when a Node fails beside a sibling, and drops the sibling's work", async () => {
    const h = held()
    const engine = engineWith(h)
    const f = flow(
      [start, agent("r1"), agent("r2"), script("after"), script("tell")],
      [edge("start", "r1"), edge("start", "r2"), edge("r2", "after"), { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }],
    )
    const runId = engine.start(f, {})
    const outcome = engine.run(runId)

    await settle()
    h.release("r1", { kind: "failed", reason: "broke" })
    await settle()
    expect(h.started).toEqual(["r1", "r2", "tell"])
    h.release("tell")

    expect(await outcome).toEqual({ status: "failed", reason: "r1: broke" })
    const events = kinds(runId)
    expect(events.filter(k => k === "run.failed-over")).toHaveLength(1)
    expect(events.indexOf("node.failed r2")).toBeLessThan(events.indexOf("run.failed-over"))
    expect(events.filter(k => k === "node.started tell")).toHaveLength(1)
    expect(events.at(-1)).toBe("run.finished")
  })

  it("takes the error edge once when two siblings fail together", async () => {
    const h = held()
    const engine = engineWith(h)
    const f = flow(
      [start, agent("r1"), agent("r2"), script("tell")],
      [edge("start", "r1"), edge("start", "r2"), { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }],
    )
    const runId = engine.start(f, {})
    const outcome = engine.run(runId)

    await settle()
    h.release("r1", { kind: "failed", reason: "broke" })
    h.release("r2", { kind: "failed", reason: "broke too" })
    await settle()
    h.release("tell")

    expect(await outcome).toEqual({ status: "failed", reason: "r1: broke" })
    expect(kinds(runId).filter(k => k === "run.failed-over" || k === "run.finished")).toEqual(["run.failed-over", "run.finished"])
    expect(h.started).toEqual(["r1", "r2", "tell"])
  })

  it("stops both running Nodes before it finishes a stopped run", async () => {
    const h = held()
    const engine = engineWith(h)
    const runId = engine.start(reviewers(), {})
    const controller = new AbortController()
    const outcome = engine.run(runId, controller.signal)

    await settle()
    controller.abort("stopped by someone")

    expect(await outcome).toEqual({ status: "stopped", reason: "stopped by someone" })
    expect(h.started).toEqual(["r1", "r2"])
    expect(kinds(runId).slice(-3)).toEqual(["node.failed r1", "node.failed r2", "run.finished"])
  })

  it("lets go of two running Nodes without a result, so the next engine runs both again", async () => {
    const h = held()
    const engine = engineWith(h)
    const f = reviewers()
    const runId = engine.start(f, {})
    const controller = new AbortController()
    const outcome = engine.run(runId, controller.signal)

    await settle()
    controller.abort(new LetGo("serve stopped"))

    expect(await outcome).toEqual({ status: "let-go", reason: "serve stopped" })
    expect(h.finished).toEqual(["r1", "r2"])
    expect(kinds(runId).some(k => k.startsWith("node.failed") || k === "run.finished")).toBe(false)
    expect(new RunState(f, runId, log.read(runId)).ready().map(n => n.id)).toEqual(["r1", "r2", "r3"])

    const again = held()
    const next = engineWith(again)
    next.adopt(f, runId)
    const resumed = next.run(runId)
    await settle()
    expect(again.started).toEqual(["r1", "r2"])
    for (const id of ["r1", "r2"]) again.release(id)
    await settle()
    again.release("r3")
    await settle()
    again.release("join")
    expect((await resumed).status).toBe("succeeded")
  })

  it("offers Nodes started together the same remainder of the budget, less the reserve", async () => {
    const h = held()
    const engine = engineWith(h)
    const outcome = engine.run(engine.start(flow([start, agent("r1"), agent("r2")], [edge("start", "r1"), edge("start", "r2")]), {}))

    await settle()
    expect(h.offers).toEqual([45, 45])

    for (const id of ["r1", "r2"]) h.release(id)
    expect((await outcome).status).toBe("succeeded")
  })

  it("lets a running Node finish once the budget is spent, then stops the run once", async () => {
    const h = held()
    const engine = engineWith(h)
    const f = flow([start, script("a"), script("b"), script("next"), script("last")], [edge("start", "a"), edge("start", "b"), edge("a", "next"), edge("b", "last")])
    const runId = engine.start(f, {})
    const outcome = engine.run(runId)

    await settle()
    h.release("a", { kind: "finished", output: "a", costUsd: 50 })
    await settle()
    expect(h.started).toEqual(["a", "b"])
    expect(h.finished).toEqual(["a"])

    h.release("b")
    expect(await outcome).toEqual({ status: "stopped", reason: "run budget of $50 spent" })
    expect(h.started).toEqual(["a", "b"])
    expect(kinds(runId).slice(-3)).toEqual(["node.finished b", "edge.taken", "run.finished"])
    expect(kinds(runId).filter(k => k === "run.finished")).toHaveLength(1)
    expect(kinds(runId)).not.toContain("node.failed b")
  })

  it("takes the error edge for a spent budget once, after the Node still running has finished", async () => {
    const h = held()
    const engine = engineWith(h)
    const f = flow(
      [start, script("a"), script("b"), script("next"), script("tell")],
      [edge("start", "a"), edge("start", "b"), edge("a", "next"), { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }],
    )
    const runId = engine.start(f, {})
    const outcome = engine.run(runId)

    await settle()
    h.release("a", { kind: "finished", output: "a", costUsd: 50 })
    await settle()
    expect(h.started).toEqual(["a", "b"])

    h.release("b")
    await settle()
    expect(h.started).toEqual(["a", "b", "tell"])
    h.release("tell")

    expect(await outcome).toEqual({ status: "stopped", reason: "run budget of $50 spent" })
    const events = kinds(runId)
    expect(events.filter(k => k === "run.failed-over")).toHaveLength(1)
    expect(events.indexOf("node.finished b")).toBeLessThan(events.indexOf("run.failed-over"))
    expect(log.read(runId).find(e => e.kind === "run.failed-over")).toMatchObject({ cause: "run:budget" })
  })

  it("lets a sibling finish when a retry finds too little budget left, then stops the run", async () => {
    const h = held()
    const engine = new Engine({ log, workspaces, sleep: async () => {}, executors: { ...basicExecutors, agent: h.executor as Executor<"agent"> } })
    const retry = { maxAttempts: 2, intervalSec: 0, on: ["agent"] }
    const runId = engine.start(flow([start, agent("r1", { retry }), agent("r2")], [edge("start", "r1"), edge("start", "r2")]), {})
    const outcome = engine.run(runId)

    await settle()
    h.release("r1", { kind: "failed", reason: "broke", costUsd: 49.5 })
    await settle()
    expect(h.finished).toEqual(["r1"])
    expect(h.started).toEqual(["r1", "r2"])

    h.release("r2")
    const { status, reason } = await outcome
    expect(status).toBe("stopped")
    expect(reason).toContain("r1 not started: $0.50 left of the $50 run budget")
    expect(kinds(runId).slice(-3)).toEqual(["node.failed r1", "node.finished r2", "run.finished"])
  })

  it("waits on a person only once the branch running beside the question has finished", async () => {
    const h = held()
    const waits: Executor<"human"> = { run: async () => ({ kind: "waiting", until: new Date(Date.now() + 60_000), question: "Ship?" }) }
    const engine = new Engine({ log, workspaces, executors: { ...basicExecutors, agent: h.executor as Executor<"agent">, human: waits } })
    const ask = { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ship?", timeoutMin: 30, ...at }
    const runId = engine.start(flow([start, ask, agent("r1")], [edge("start", "ask"), edge("start", "r1")]), {})
    let outcome: unknown
    const run = engine.run(runId).then(o => (outcome = o))

    await settle()
    expect(kinds(runId)).toContain("node.waiting ask")
    expect(outcome).toBeUndefined()

    h.release("r1")
    expect(await run).toMatchObject({ status: "waiting" })
    expect(kinds(runId).slice(-2)).toEqual(["node.finished r1", "run.waiting"])
  })
})

describe("Engines sharing a folder's agent slots", () => {
  it("runs at most two agents across two Runs, queues the rest in ready order, and starts them as slots free up", async () => {
    const log = new MemoryEventLog()
    const workspaces = new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-slots-")))
    const slots = new AgentSlots({ max: 2 })
    const h = held()
    const engine = () => new Engine({ log, workspaces, slots, executors: { ...basicExecutors, agent: h.executor as Executor<"agent"> } })
    const pair = (id: string) =>
      Flow.parse({ id, name: id, version: 1, policy: { budgetUsd: 50, maxAgents: 2 }, nodes: [start, agent(`${id}-a`), agent(`${id}-b`), end("done")], edges: [edge("start", `${id}-a`), edge("start", `${id}-b`), edge(`${id}-a`, "done"), edge(`${id}-b`, "done")] })
    const one = engine()
    const two = engine()
    const first = one.start(pair("one"), {})
    const second = two.start(pair("two"), {})
    const outcomes = [one.run(first), two.run(second)]
    await settle()

    expect(h.started).toEqual(["one-a", "one-b"])
    const queued = log.read(second).filter(e => e.kind === "node.queued")
    expect(queued.map(e => "nodeId" in e && e.nodeId)).toEqual(["two-a", "two-b"])
    expect(queued[0]).toMatchObject({ provider: "claude", holders: [{ runId: first, flowId: "one", nodeId: "one-a" }, { runId: first, flowId: "one", nodeId: "one-b" }] })
    // A queued Node's clock hasn't started: nothing records it starting until it has a slot.
    expect(log.read(second).some(e => e.kind === "node.started" && e.nodeId === "two-a")).toBe(false)

    h.release("one-b")
    await settle()
    expect(h.started).toEqual(["one-a", "one-b", "two-a"])
    h.release("one-a")
    await settle()
    h.release("two-a")
    h.release("two-b")
    expect((await Promise.all(outcomes)).map(o => o.status)).toEqual(["succeeded", "succeeded"])
    expect(h.peak()).toBe(2)
    expect(log.read(second).filter(e => e.kind === "node.queued")).toHaveLength(2)
  })

  it("re-queues a Node whose last Event is node.queued when the Run resumes", async () => {
    const log = new MemoryEventLog()
    const workspaces = new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-slots-")))
    const h = held()
    const engine = new Engine({ log, workspaces, slots: new AgentSlots({ max: 1 }), executors: { ...basicExecutors, agent: h.executor as Executor<"agent"> } })
    const f = flow([start, agent("a"), end("done")], [edge("start", "a"), edge("a", "done")])
    const runId = engine.start(f, {})
    log.append({ kind: "node.started", runId, nodeId: "start" })
    log.append({ kind: "node.finished", runId, nodeId: "start", output: {}, costUsd: 0 })
    log.append({ kind: "edge.taken", runId, edgeId: "start-a", traversal: 1 })
    log.append({ kind: "node.queued", runId, nodeId: "a", provider: "claude", holders: [] })
    const outcome = engine.run(runId)
    await settle()
    expect(h.started).toEqual(["a"])
    h.release("a")
    expect((await outcome).status).toBe("succeeded")
  })
})

describe("a queued agent Node and the Run's budget", () => {
  it("doesn't start once the Node ahead of it has spent the budget while it waited", async () => {
    const log = new MemoryEventLog()
    const workspaces = new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-slots-")))
    const h = held()
    const engine = new Engine({ log, workspaces, slots: new AgentSlots({ max: 1 }), executors: { ...basicExecutors, agent: h.executor as Executor<"agent"> } })
    const f = flow([start, agent("a"), agent("b"), end("done")], [edge("start", "a"), edge("start", "b"), edge("a", "done"), edge("b", "done")], { budgetUsd: 5, maxAgents: 2 })
    const runId = engine.start(f, {})
    const outcome = engine.run(runId)
    await settle()
    expect(h.started).toEqual(["a"])

    h.release("a", { kind: "finished", output: "a", costUsd: 5 })
    const ended = await outcome
    expect(h.started).toEqual(["a"])
    expect(ended).toMatchObject({ status: "stopped", reason: expect.stringContaining("budget") })
    expect(log.read(runId).some(e => e.kind === "node.started" && e.nodeId === "b")).toBe(false)
  })
})
