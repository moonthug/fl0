import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "./engine.ts"
import { MemoryEventLog, type Stamped } from "./events.ts"
import { basicExecutors } from "./executors/basic.ts"
import { SubflowExecutor } from "./executors/subflow.ts"
import { SharedFolder } from "./workspaces.ts"

const at = { x: 0, y: 0 }

// start → gate, which fails; its fail edge goes to `mid` and back to the gate once, so the gate is visited twice.
const loop = ({ gate = "echo ran >> \"$1\"; echo checked; exit 1", mid = "true", version = 1 } = {}, ranLog: string) =>
  Flow.parse({
    id: "loop", name: "loop", version, policy: { budgetUsd: 5 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
      { id: "gate", type: "gate", label: "Gate", shell: "sh", script: gate.replaceAll("\"$1\"", ranLog), cache: "tree", ...at },
      { id: "mid", type: "script", label: "Mid", shell: "sh", script: mid, ...at },
    ],
    edges: [
      { id: "s-g", from: { node: "start", port: "out" }, to: { node: "gate", port: "in" } },
      { id: "g-m", from: { node: "gate", port: "fail" }, to: { node: "mid", port: "in" } },
      { id: "m-g", from: { node: "mid", port: "out" }, to: { node: "gate", port: "in" }, maxTraversals: 1 },
    ],
  })

const finished = (events: Stamped[], nodeId: string) => events.filter(e => e.kind === "node.finished" && e.nodeId === nodeId) as Extract<Stamped, { kind: "node.finished" }>[]

// Child Flows a subflow Node can start, by id.
const children: Record<string, Flow> = {}

describe("a gate with cache: \"tree\"", () => {
  let repo: string
  let ranLog: string
  let log: MemoryEventLog
  let engine: Engine
  const runs = () => readFileSync(ranLog, "utf8").split("\n").filter(Boolean).length
  const go = async (flow: Flow, opts: { noCache?: boolean } = {}) => {
    const runId = engine.start(flow, {}, opts)
    await engine.run(runId)

    return log.read(runId)
  }

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "fl0-gate-cache-"))
    ranLog = join(mkdtempSync(join(tmpdir(), "fl0-gate-cache-log-")), "ran")
    writeFileSync(ranLog, "")
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { cwd: repo })
    git("init", "-q")
    writeFileSync(join(repo, "a.txt"), "a\n")
    git("add", "a.txt")
    git("commit", "-qm", "first")
    log = new MemoryEventLog()
    const subflow = new SubflowExecutor({ flows: id => children[id], engine: () => engine, log })
    engine = new Engine({ log, executors: { ...basicExecutors, subflow }, workspaces: new SharedFolder(repo) })
  })

  it("reuses the first visit's result when nothing changed, recorded as cached and taking the same port", async () => {
    const events = await go(loop({}, ranLog))
    const [first, second] = finished(events, "gate")

    expect(runs()).toBe(1)
    expect(first!.cacheKey).toBeDefined()
    expect(first!.cached).toBeUndefined()
    expect(second).toMatchObject({ cached: { runId: first!.runId, seq: first!.seq }, cacheKey: first!.cacheKey, port: "fail", output: first!.output, costUsd: 0 })
  })

  it("runs again when a Node between the visits changes a file", async () => {
    await go(loop({ mid: "echo more >> a.txt" }, ranLog))
    expect(runs()).toBe(2)
  })

  it("runs again when a {{…}} value in its command changes", async () => {
    const events = await go(loop({ gate: "echo {{edges.m-g.traversals}} >> \"$1\"; exit 1" }, ranLog))
    expect(runs()).toBe(2)
    expect(finished(events, "gate").every(e => e.cached === undefined)).toBe(true)
  })

  it("runs every time in a Run started with noCache", async () => {
    const events = await go(loop({}, ranLog), { noCache: true })
    expect(runs()).toBe(2)
    expect(events.find(e => e.kind === "run.started")).toMatchObject({ noCache: true })
  })

  it("reuses an earlier Run's attempt on the same Flow version, not on another", async () => {
    const before = await go(loop({}, ranLog))
    const events = await go(loop({}, ranLog))
    expect(runs()).toBe(1)
    expect(finished(events, "gate")[0]!.cached).toEqual({ runId: before[0]!.runId, seq: finished(before, "gate")[0]!.seq })

    await go(loop({ version: 2 }, ranLog))
    expect(runs()).toBe(2)
  })

  it("never reuses a visit that ran out of time", async () => {
    // First visit sleeps past the 1s timeout; the second finds the marker and exits at once.
    const slow = `echo ran >> "$1"; if [ -e "$1.seen" ]; then exit 1; fi; touch "$1.seen"; sleep 5`
    const flow = loop({ gate: slow }, ranLog)
    const timed = { ...flow, nodes: flow.nodes.map(n => (n.id === "gate" ? { ...n, timeoutSec: 1 } : n)) } as Flow
    const events = await go(timed)
    const [first, second] = finished(events, "gate")

    expect(runs()).toBe(2)
    expect(first!.cacheKey).toBeUndefined()
    expect(second!.cached).toBeUndefined()
  }, 15_000)

  it("never reuses a command its Run stopped", async () => {
    const flow = Flow.parse({
      id: "stops", name: "stops", version: 1, policy: { budgetUsd: 5 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "check", type: "script", label: "Check", shell: "sh", script: `echo ran >> ${ranLog}; sleep 30`, cache: "tree", ...at },
      ],
      edges: [{ id: "s-c", from: { node: "start", port: "out" }, to: { node: "check", port: "in" } }],
    })
    const runId = engine.start(flow, {})
    const controller = new AbortController()
    const done = engine.run(runId, controller.signal)
    await expect.poll(runs).toBe(1)
    controller.abort("stopped by me")
    await done

    const failed = log.read(runId).find(e => e.kind === "node.failed")
    expect(failed).toMatchObject({ nodeId: "check", reason: "stopped by me" })
    expect(failed && "cacheKey" in failed).toBe(false)
  }, 15_000)

  it("reuses a script Node's failure when its command exited non-zero, with cause script", async () => {
    const flow = Flow.parse({
      id: "fails", name: "fails", version: 1, policy: { budgetUsd: 5 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "check", type: "script", label: "Check", shell: "sh", script: `echo ran >> ${ranLog}; exit 3`, cache: "tree", ...at },
      ],
      edges: [{ id: "s-c", from: { node: "start", port: "out" }, to: { node: "check", port: "in" } }],
    })
    const first = (await go(flow)).find(e => e.kind === "node.failed")
    const second = (await go(flow)).find(e => e.kind === "node.failed")

    expect(runs()).toBe(1)
    expect(first).toMatchObject({ cause: "script", cacheKey: expect.any(String) })
    expect(second).toMatchObject({ cause: "script", reason: (first as { reason: string }).reason, cached: { runId: first!.runId, seq: first!.seq } })
  })

  it("never reuses a command a signal ended, which has no exit code", async () => {
    await go(loop({ gate: "echo ran >> \"$1\"; kill -9 $$" }, ranLog))
    expect(runs()).toBe(2)
  })

  // By design: FL0_RUN_ID changes every Run, so keying on it would rule out reuse across Runs; the field's help says so.
  it("reuses across Runs a result that printed FL0_RUN_ID, which the key leaves out", async () => {
    const before = await go(loop({ gate: "echo ran >> \"$1\"; echo $FL0_RUN_ID; exit 1" }, ranLog))
    const events = await go(loop({ gate: "echo ran >> \"$1\"; echo $FL0_RUN_ID; exit 1" }, ranLog))

    expect(runs()).toBe(1)
    expect((finished(events, "gate")[0]!.output as { stdout: string }).stdout).toContain(before[0]!.runId)
  })

  it("runs a subflow's cached gate again when the parent Run was started with noCache", async () => {
    children.child = Flow.parse({
      id: "child", name: "child", version: 1, policy: { budgetUsd: 5 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "gate", type: "gate", label: "Gate", shell: "sh", script: `echo ran >> ${ranLog}`, cache: "tree", ...at },
      ],
      edges: [{ id: "s-g", from: { node: "start", port: "out" }, to: { node: "gate", port: "in" } }],
    })
    const parent = Flow.parse({
      id: "parent", name: "parent", version: 1, policy: { budgetUsd: 5 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "sub", type: "subflow", label: "Sub", flow: "child", ...at },
      ],
      edges: [{ id: "s-sub", from: { node: "start", port: "out" }, to: { node: "sub", port: "in" } }],
    })

    await go(parent)
    await go(parent)
    expect(runs()).toBe(1)
    await go(parent, { noCache: true })
    expect(runs()).toBe(2)
  })

  it("runs the Node a plain retry starts from, but reuses the ones it passes through later", async () => {
    const flow = Flow.parse({
      id: "retry", name: "retry", version: 1, policy: { budgetUsd: 5 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "first", type: "gate", label: "First", shell: "sh", script: `echo first >> ${ranLog}`, cache: "tree", ...at },
        { id: "check", type: "script", label: "Check", shell: "sh", script: `echo ran >> ${ranLog}; exit 3`, cache: "tree", ...at },
      ],
      edges: [{ id: "s-f", from: { node: "start", port: "out" }, to: { node: "first", port: "in" } }, { id: "f-c", from: { node: "first", port: "pass" }, to: { node: "check", port: "in" } }],
    })
    const runId = (await go(flow))[0]!.runId
    const retried = await engine.retry(runId, { from: "check", by: "me" })
    if (retried.kind !== "retrying") throw new Error(retried.reason)
    await retried.done
    const failed = log.read(runId).filter(e => e.kind === "node.failed" && e.nodeId === "check")
    expect(readFileSync(ranLog, "utf8").split("\n").filter(l => l === "ran")).toHaveLength(2)
    expect(failed.map(e => "cached" in e)).toEqual([false, false])
    expect(failed[1]).toMatchObject({ cacheKey: expect.any(String) })

    // From the start, the gate it passes is reused and only the retried-from Node runs again.
    const again = await engine.retry(runId, { from: "first", by: "me" })
    if (again.kind !== "retrying") throw new Error(again.reason)
    await again.done
    expect(readFileSync(ranLog, "utf8").split("\n").filter(l => l === "first")).toHaveLength(2)
  })

  it("records a key on a forced run, which the next ordinary Run reuses", async () => {
    const forced = await go(loop({}, ranLog), { noCache: true })
    expect(finished(forced, "gate")[1]!.cacheKey).toBeDefined()
    const events = await go(loop({}, ranLog))

    expect(runs()).toBe(2)
    expect(finished(events, "gate")[0]!.cached).toEqual({ runId: forced[0]!.runId, seq: finished(forced, "gate")[1]!.seq })
  })

  it("runs again on a retry given noCache", async () => {
    const events = await go(loop({}, ranLog))
    const runId = events[0]!.runId
    const retried = await engine.retry(runId, { from: "gate", by: "me", noCache: true })
    if (retried.kind !== "retrying") throw new Error(retried.reason)
    await retried.done

    expect(log.read(runId).find(e => e.kind === "run.retried")).toMatchObject({ noCache: true })
    expect(runs()).toBe(3)
  })
})
