import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Engine, LetGo } from "./engine.ts"
import { MemoryEventLog } from "./events.ts"
import { AgentExecutor } from "./executors/agent.ts"
import { basicExecutors } from "./executors/basic.ts"
import { SubflowExecutor } from "./executors/subflow.ts"
import { FakeRunner, fakeFinished, type FakeStep } from "./providers/fake.ts"
import { SkillLibrary } from "./skills.ts"
import { AgentSlots } from "./slots.ts"
import { RunState } from "./state.ts"
import { SharedFolder } from "./workspaces.ts"

const at = { x: 0, y: 0 }
const schema = { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] }
const NOW = Date.parse("2026-12-30T10:00:00Z")
const RESET = "2026-12-30T14:30:00.000Z"
const HOUR = 3_600_000

const edge = (from: string, to: string) => ({ id: `${from}-${to}`, from: { node: from, port: "out" }, to: { node: to, port: "in" } })
const agent = (id: string, more: object = {}) => ({ id, type: "agent", label: id, prompt: "go", output: schema, ...at, ...more })
const flowOf = (id: string, nodes: object[], edges: object[], more: object = {}) =>
  Flow.parse({ id, name: id, version: 1, policy: { budgetUsd: 5 }, nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, ...nodes], edges, ...more })

const limited = (over: object = {}): FakeStep => ({ result: { kind: "failed", reason: "agent stopped: You've hit your limit", cause: "agent:usage_limit", costUsd: 0.1, sessionId: "s1", resetsAt: new Date(RESET), ...over } })
const done: FakeStep = { result: fakeFinished({ summary: "done" }, 0.25, "s2") }

describe("a wait for a usage limit's reset", () => {
  let log: MemoryEventLog
  let clock: number
  let workspace: string
  let library: SkillLibrary

  beforeEach(() => {
    log = new MemoryEventLog()
    clock = NOW
    workspace = mkdtempSync(join(tmpdir(), "fl0-usage-"))
    const dir = mkdtempSync(join(tmpdir(), "fl0-lib-"))
    mkdirSync(join(dir, ".claude-plugin"))
    writeFileSync(join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name: "fl0" }))
    library = new SkillLibrary(dir)
  })

  // Each sleep moves the clock on by what was slept, so hours pass at once; held, it sleeps until the signal aborts.
  const passing = async (ms: number) => void (clock += ms)
  const held = (_ms: number, signal: AbortSignal) => new Promise<void>(resolve => (signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve(), { once: true })))

  function engineOf(runner: FakeRunner, { sleep = passing, slots, flows = [] }: { sleep?: typeof held; slots?: AgentSlots; flows?: Flow[] } = {}): Engine {
    const subflow = new SubflowExecutor({ flows: id => flows.find(f => f.id === id), engine: () => engine, log })
    const engine: Engine = new Engine({ log, executors: { ...basicExecutors, subflow, agent: new AgentExecutor({ library, runners: { claude: runner } }) }, workspaces: new SharedFolder(workspace), sleep, now: () => clock, slots })

    return engine
  }

  const kinds = (runId: string) => log.read(runId).filter(e => e.kind !== "node.log" && e.kind !== "workspace.opened" && e.kind !== "edge.taken").map(e => ("nodeId" in e ? `${e.kind} ${e.nodeId}` : e.kind))
  const waits = (runId: string) => log.read(runId).flatMap(e => (e.kind === "run.waiting" ? [e] : []))
  const parked = (runId: string) => vi.waitFor(() => expect(log.read(runId).at(-1)?.kind).toBe("run.waiting"))

  const build = flowOf("build", [agent("build")], [edge("start", "build")])

  it("waits for the reset, then goes on with the same attempt and session, whatever the retry policy", async () => {
    const runner = new FakeRunner([limited(), done])
    const engine = engineOf(runner)
    const runId = engine.start(build, {})
    const outcome = await engine.run(runId)

    expect(outcome.status).toBe("succeeded")
    expect(new Date(clock).toISOString()).toBe(RESET)
    expect(kinds(runId).slice(3)).toEqual(["node.started build", "node.retrying build", "run.waiting", "run.resumed", "node.started build", "node.finished build", "run.finished"])
    expect(log.read(runId).find(e => e.kind === "node.retrying")).toMatchObject({ attempt: 1, cause: "agent:usage_limit", until: RESET, provider: "claude", delaySec: 4.5 * 3600 })
    expect(waits(runId)).toMatchObject([{ nodeIds: ["build"], until: RESET }])
    expect(runner.requests.map(r => r.resume)).toEqual([undefined, "s1"])
    expect(new RunState(build, runId, log.read(runId)).spentUsd).toBeCloseTo(0.35)
  })

  it("uses up none of the Node's attempts, however often the limit is hit", async () => {
    const crash: FakeStep = { result: { kind: "failed", reason: "crashed", cause: "agent:error_during_execution" } }
    const flow = flowOf("tries", [agent("build", { retry: { maxAttempts: 2, intervalSec: 1 } })], [edge("start", "build")])
    const engine = engineOf(new FakeRunner([limited(), crash, limited({ resetsAt: new Date(NOW + 9 * HOUR) }), done]))
    const runId = engine.start(flow, {})

    expect((await engine.run(runId)).status).toBe("succeeded")
    expect(log.read(runId).flatMap(e => (e.kind === "node.retrying" ? [[e.attempt, e.cause]] : []))).toEqual([[1, "agent:usage_limit"], [1, "agent:error_during_execution"], [2, "agent:usage_limit"]])
  })

  it("waits an hour when no reset was given, and at least a minute when it has already passed", async () => {
    const engine = engineOf(new FakeRunner([limited({ resetsAt: undefined }), limited({ resetsAt: new Date(NOW) }), done]))
    const runId = engine.start(build, {})
    await engine.run(runId)

    expect(log.read(runId).flatMap(e => (e.kind === "node.retrying" ? [e.delaySec] : []))).toEqual([3600, 60])
  })

  it("holds no agent slot while it waits", async () => {
    const slots = new AgentSlots({ max: 1, perProvider: {} })
    const engine = engineOf(new FakeRunner([limited()]), { sleep: held, slots })
    const runId = engine.start(build, {})
    const stop = new AbortController()
    const run = engine.run(runId, stop.signal)
    await parked(runId)

    expect(slots.holders()).toEqual([])
    stop.abort("enough")
    await run
  })

  it("leaves its place among the Flow's maxAgents to the next agent", async () => {
    const flow = flowOf("mixed", [agent("a"), agent("b")], [edge("start", "a"), edge("start", "b")], { policy: { budgetUsd: 5, maxAgents: 1 } })
    const engine = engineOf(new FakeRunner([limited(), done]), { sleep: held })
    const runId = engine.start(flow, {})
    const stop = new AbortController()
    const run = engine.run(runId, stop.signal)
    await parked(runId)

    expect(kinds(runId)).toContain("node.finished b")
    stop.abort("enough")
    await run
  })

  it("is taken up by the next engine after a restart, which waits only what is left", async () => {
    const first = engineOf(new FakeRunner([limited()]), { sleep: held })
    const runId = first.start(build, {})
    const process = new AbortController()
    const run = first.run(runId, process.signal)
    await parked(runId)
    expect(first.paused(runId)).toBe(true)
    process.abort(new LetGo("restart"))
    expect((await run).status).toBe("let-go")
    expect(log.read(runId).at(-1)?.kind).toBe("run.waiting")

    clock = NOW + 4 * HOUR
    const slept: number[] = []
    const runner = new FakeRunner([done])
    const second = engineOf(runner, { sleep: async ms => { slept.push(ms); clock += ms } })
    second.adopt(build, runId)

    expect((await second.run(runId)).status).toBe("succeeded")
    expect(slept.reduce((a, b) => a + b)).toBe(HOUR / 2)
    expect(runner.requests[0]!.resume).toBe("s1")
  })

  it("stops waiting when the Run is stopped", async () => {
    const runner = new FakeRunner([limited(), done])
    const engine = engineOf(runner, { sleep: held })
    const runId = engine.start(build, {})
    const stop = new AbortController()
    const run = engine.run(runId, stop.signal)
    await parked(runId)
    stop.abort("stopped by someone")

    expect(await run).toEqual({ status: "stopped", reason: "stopped by someone" })
    expect(runner.requests).toHaveLength(1)
    expect(engine.paused(runId)).toBe(false)
    expect(new RunState(build, runId, log.read(runId)).spentUsd).toBeCloseTo(0.1)
  })

  it("is ready again when its engine went while it was queued for a slot after the wait", () => {
    const engine = engineOf(new FakeRunner([done]))
    const runId = engine.start(build, {})
    log.append({ kind: "node.started", runId, nodeId: "start" })
    log.append({ kind: "node.finished", runId, nodeId: "start", output: {}, costUsd: 0, port: "out" })
    log.append({ kind: "edge.taken", runId, edgeId: "start-build", traversal: 1 })
    log.append({ kind: "node.started", runId, nodeId: "build" })
    log.append({ kind: "node.retrying", runId, nodeId: "build", attempt: 1, cause: "agent:usage_limit", delaySec: 60, reason: "limit", until: RESET, provider: "claude" })
    log.append({ kind: "node.queued", runId, nodeId: "build", provider: "claude", holders: [] })

    expect(new RunState(build, runId, log.read(runId)).ready().map(n => n.id)).toEqual(["build"])
  })

  it("says the Run waits only once the branch beside it is done", async () => {
    let release = () => {}
    const gate = new Promise<void>(resolve => (release = resolve))
    const runner = new FakeRunner([limited(), { ...done, act: () => gate }])
    const flow = flowOf("two", [agent("a"), agent("b")], [edge("start", "a"), edge("start", "b")])
    const engine = engineOf(runner, { sleep: held })
    const runId = engine.start(flow, {})
    const stop = new AbortController()
    const run = engine.run(runId, stop.signal)
    await vi.waitFor(() => expect(kinds(runId)).toContain("node.retrying a"))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(waits(runId)).toEqual([])

    release()
    await parked(runId)
    expect(waits(runId)).toMatchObject([{ nodeIds: ["a"] }])
    stop.abort("enough")
    await run
  })

  it("shows a parent Run waiting while its child Run is, and going on with it", async () => {
    const child = flowOf("child", [agent("build")], [edge("start", "build")])
    const parent = flowOf("parent", [{ id: "sub", type: "subflow", label: "Sub", flow: "child", ...at }], [edge("start", "sub")])
    const engine = engineOf(new FakeRunner([limited(), done]), { flows: [child] })
    const runId = engine.start(parent, {})

    expect((await engine.run(runId)).status).toBe("succeeded")
    expect(kinds(runId).slice(3)).toEqual(["node.started sub", "run.waiting", "run.resumed", "node.finished sub", "run.finished"])
    expect(waits(runId)).toMatchObject([{ nodeIds: ["sub"], until: RESET }])
  })

  it("goes on with the same child Run after a restart", async () => {
    const child = flowOf("child", [agent("build")], [edge("start", "build")])
    const parent = flowOf("parent", [{ id: "sub", type: "subflow", label: "Sub", flow: "child", ...at }], [edge("start", "sub")])
    const first = engineOf(new FakeRunner([limited()]), { sleep: held, flows: [child] })
    const runId = first.start(parent, {})
    const process = new AbortController()
    const run = first.run(runId, process.signal)
    await parked(runId)
    process.abort(new LetGo("restart"))
    await run
    expect(kinds(runId).at(-1)).toBe("run.waiting")

    const second = engineOf(new FakeRunner([done]), { flows: [child] })
    second.adopt(parent, runId)

    expect((await second.run(runId)).status).toBe("succeeded")
    expect(log.children(runId)).toHaveLength(1)
    expect(new Date(clock).toISOString()).toBe(RESET)
  })
})
