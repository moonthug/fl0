import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "./engine.ts"
import { MemoryEventLog } from "./events.ts"
import type { Executors } from "./executor.ts"
import { AgentExecutor } from "./executors/agent.ts"
import { basicExecutors } from "./executors/basic.ts"
import { FakeRunner, fakeFinished, type FakeStep } from "./providers/fake.ts"
import { SkillLibrary } from "./skills.ts"
import { RunState } from "./state.ts"
import { SharedFolder } from "./workspaces.ts"

const at = { x: 0, y: 0 }
const trigger = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
const schema = { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] }

// One result per call, each with session id s<n>: "success", or the stop reason it fails with.
function stubRunner(results: string[], costUsd = 0.25): FakeRunner {
  return new FakeRunner(results.map((r, i): FakeStep => ({
    result: r === "success"
      ? fakeFinished({ summary: "done" }, costUsd, `s${i + 1}`)
      : { kind: "failed", reason: `agent stopped: ${r}`, cause: `agent:${r}`, costUsd, sessionId: `s${i + 1}` },
  })))
}

function flow(nodes: unknown[], edges: unknown[], budgetUsd = 5) {
  return Flow.parse({ id: "test", name: "Test", version: 1, policy: { budgetUsd }, nodes: [trigger, ...nodes], edges })
}

const build = (retry?: unknown) => ({ id: "build", type: "agent", label: "Build", prompt: "go", output: schema, ...at, ...(retry ? { retry } : {}) })

describe("retry policy", () => {
  let workspace: string
  let log: MemoryEventLog
  let slept: number[]

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), "fl0-retry-"))
    log = new MemoryEventLog()
    slept = []
  })

  function engine(executors: Executors) {
    const sleep = async (ms: number) => { slept.push(ms) }
    return new Engine({ log, executors: { ...basicExecutors, ...executors }, workspaces: new SharedFolder(workspace), sleep })
  }

  function agentEngine(runner: FakeRunner) {
    const library = mkdtempSync(join(tmpdir(), "fl0-lib-"))
    mkdirSync(join(library, ".claude-plugin"))
    writeFileSync(join(library, ".claude-plugin/plugin.json"), JSON.stringify({ name: "fl0" }))

    return engine({ agent: new AgentExecutor({ library: new SkillLibrary(library), runners: { claude: runner } }) })
  }
  const kinds = (runId: string) => log.read(runId).filter(e => "nodeId" in e || e.kind === "edge.taken").map(e => ("nodeId" in e ? `${e.kind}:${e.nodeId}` : `${e.kind}:${(e as { edgeId: string }).edgeId}`))

  it("retries an agent that errored during execution, resuming its session", async () => {
    const runner = stubRunner(["error_during_execution", "success"])
    const e = agentEngine(runner)
    const runId = e.start(flow([build({ maxAttempts: 3, intervalSec: 1 })], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }]), {})

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(runner.requests).toHaveLength(2)
    expect(runner.requests[0]!.resume).toBeUndefined()
    expect(runner.requests[1]!.resume).toBe("s1")
    expect(log.read(runId).find(ev => ev.kind === "node.retrying")).toMatchObject({ nodeId: "build", attempt: 1, cause: "agent:error_during_execution", delaySec: 1, costUsd: 0.25, sessionId: "s1" })
    expect(log.read(runId).some(ev => ev.kind === "node.failed")).toBe(false)
    expect(slept).toEqual([1000])
  })

  it("counts a retried attempt's cost in the run's spend", async () => {
    const runner = stubRunner(["error_during_execution", "success"])
    const e = agentEngine(runner)
    const f = flow([build({ maxAttempts: 2 })], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }])
    const runId = e.start(f, {})
    await e.run(runId)

    expect(new RunState(f, runId, log.read(runId)).spentUsd).toBe(0.5)
  })

  it("fails at once on a failure kind not in `on`", async () => {
    const runner = stubRunner(["error_max_turns", "success"])
    const e = agentEngine(runner)
    const runId = e.start(flow([build({ maxAttempts: 3 })], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }]), {})

    expect((await e.run(runId)).status).toBe("failed")
    expect(runner.requests).toHaveLength(1)
    expect(log.read(runId).some(ev => ev.kind === "node.retrying")).toBe(false)
    expect(log.read(runId).find(ev => ev.kind === "node.failed")).toMatchObject({ cause: "agent:error_max_turns" })
  })

  it("does not retry a node without a retry policy", async () => {
    const runner = stubRunner(["error_during_execution", "success"])
    const e = agentEngine(runner)
    const runId = e.start(flow([build()], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }]), {})

    expect((await e.run(runId)).status).toBe("failed")
    expect(runner.requests).toHaveLength(1)
  })

  it("uses up its retries before taking the run's error edge", async () => {
    let runs = 0
    const script = { run: async () => { runs++; return { kind: "failed" as const, reason: "exited 1", cause: "script" } } }
    const e = engine({ script })
    const f = flow(
      [
        { id: "boom", type: "script", label: "Boom", cmd: ["false"], retry: { maxAttempts: 2, on: ["script"] }, ...at },
        { id: "fallback", type: "decision", label: "Fallback", mode: "expr", expr: "true", ...at },
      ],
      [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "boom", port: "in" } }, { id: "b-fallback", from: { node: "run", port: "error" }, to: { node: "fallback", port: "in" } }],
    )
    const runId = e.start(f, {})

    expect((await e.run(runId)).status).toBe("failed")
    expect(runs).toBe(2)
    expect(kinds(runId).filter(k => k.endsWith(":boom") || k.endsWith(":b-fallback"))).toEqual([
      "node.started:boom", "node.retrying:boom", "node.started:boom", "node.failed:boom", "edge.taken:b-fallback",
    ])
  })

  it("retries a gate that failed to run, then carries on", async () => {
    let runs = 0
    const gate = { run: async () => (++runs === 1 ? { kind: "failed" as const, reason: "timed out", cause: "script" } : { kind: "finished" as const, output: { exitCode: 0 } }) }
    const e = engine({ gate })
    const f = flow(
      [{ id: "check", type: "gate", label: "Check", cmd: ["true"], retry: { maxAttempts: 2, intervalSec: 0, on: ["script"] }, ...at }],
      [{ id: "s-c", from: { node: "start", port: "out" }, to: { node: "check", port: "in" } }],
    )
    const runId = e.start(f, {})

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(runs).toBe(2)
    expect(log.read(runId).find(ev => ev.kind === "node.retrying")).toMatchObject({ nodeId: "check", cause: "script", delaySec: 0 })
  })

  it("does not retry once the run budget is spent", async () => {
    const runner = stubRunner(["error_during_execution", "success"], 3)
    const e = agentEngine(runner)
    const runId = e.start(flow([build({ maxAttempts: 3 })], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }], 2), {})

    expect((await e.run(runId)).status).toBe("failed")
    expect(runner.requests).toHaveLength(1)
    expect(log.read(runId).some(ev => ev.kind === "node.retrying")).toBe(false)
    expect(log.read(runId).find(ev => ev.kind === "node.failed")).toMatchObject({ cause: "agent:error_during_execution", costUsd: 3 })
  })

  it("backs off exponentially up to the cap", async () => {
    const store = { run: async () => ({ kind: "failed" as const, reason: "503", cause: "adapter" }) }
    const e = engine({ store })
    const f = flow(
      [{ id: "save", type: "store", label: "Save", adapter: "jira", op: "comment", retry: { maxAttempts: 4, intervalSec: 2, backoffRate: 3, maxDelaySec: 10 }, ...at }],
      [{ id: "s-s", from: { node: "start", port: "out" }, to: { node: "save", port: "in" } }],
    )
    const runId = e.start(f, {})

    expect((await e.run(runId)).status).toBe("failed")
    const retrying = log.read(runId).flatMap(ev => (ev.kind === "node.retrying" ? [ev] : []))
    expect(retrying.map(ev => [ev.attempt, ev.delaySec])).toEqual([[1, 2], [2, 6], [3, 10]])
    expect(slept).toEqual([2000, 6000, 10000])
    expect(log.read(runId).filter(ev => ev.kind === "node.failed")).toHaveLength(1)
  })

  it("stops waiting when the run is aborted, still recording the node's failure once", async () => {
    const store = { run: async () => ({ kind: "failed" as const, reason: "503", cause: "adapter", costUsd: 0.1 }) }
    const controller = new AbortController()
    const e = new Engine({ log, executors: { ...basicExecutors, store }, workspaces: new SharedFolder(workspace), sleep: async () => { controller.abort() } })
    const f = flow(
      [{ id: "save", type: "store", label: "Save", adapter: "jira", op: "comment", retry: { maxAttempts: 3 }, ...at }],
      [{ id: "s-s", from: { node: "start", port: "out" }, to: { node: "save", port: "in" } }],
    )
    const runId = e.start(f, {})

    expect((await e.run(runId, controller.signal)).status).toBe("stopped")
    expect(log.read(runId).filter(ev => ev.kind === "node.started" && ev.nodeId === "save")).toHaveLength(1)
    expect(log.read(runId).filter(ev => ev.kind === "node.failed")).toEqual([expect.objectContaining({ nodeId: "save", cause: "adapter", reason: "503" })])
    // The retrying event already counted the attempt's cost.
    expect(new RunState(f, runId, log.read(runId)).spentUsd).toBe(0.1)
  })
})
