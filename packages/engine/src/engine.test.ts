import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "./engine.ts"
import { MemoryEventLog } from "./events.ts"
import type { Executor } from "./executor.ts"
import { basicExecutors } from "./executors/basic.ts"
import { RunState } from "./state.ts"
import { SharedFolder } from "./workspaces.ts"

const node = (cmd: string) => ["node", "-e", cmd]
const at = { x: 0, y: 0 }

// Exits 1 until it has been called `passOn` times; the count lives in a file in the workspace.
const flaky = (passOn: number) =>
  node(`const f='count';const fs=require('fs');const n=(fs.existsSync(f)?+fs.readFileSync(f,'utf8'):0)+1;fs.writeFileSync(f,String(n));process.exit(n>=${passOn}?0:1)`)

function flow(nodes: unknown[], edges: unknown[], budgetUsd = 5) {
  return Flow.parse({ id: "test", name: "Test", version: 1, policy: { budgetUsd }, nodes, edges })
}

function retryFlow(passOn: number, maxTraversals: number) {
  return flow(
    [
      { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
      { id: "work", type: "script", label: "Work", cmd: node("0"), ...at },
      { id: "gate", type: "gate", label: "Gate", cmd: flaky(passOn), ...at },
      { id: "done", type: "script", label: "Done", cmd: node("console.log('done')"), ...at },
    ],
    [
      { id: "s-w", from: "start", to: "work" },
      { id: "w-g", from: "work", to: "gate" },
      { id: "g-fail", from: "gate", to: "work", when: "output.exitCode != 0", maxTraversals },
      { id: "g-pass", from: "gate", to: "done", when: "output.exitCode = 0" },
    ],
  )
}

describe("Engine", () => {
  let workspace: string
  let log: MemoryEventLog
  let engine: Engine

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), "fl0-engine-"))
    log = new MemoryEventLog()
    engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(workspace) })
  })

  const path = (runId: string) =>
    log.read(runId).flatMap(e => (e.kind === "node.started" ? [e.nodeId] : []))

  it("takes the branch whose condition holds", async () => {
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "big", type: "decision", label: "Big?", mode: "expr", expr: "trigger.size > 10", ...at },
        { id: "yes", type: "script", label: "Yes", cmd: node("0"), ...at },
        { id: "no", type: "script", label: "No", cmd: node("0"), ...at },
      ],
      [
        { id: "s-b", from: "start", to: "big" },
        { id: "b-yes", from: "big", to: "yes", when: "output = true" },
        { id: "b-no", from: "big", to: "no", when: "output = false" },
      ],
    )
    const runId = engine.start(f, { size: 3 })

    expect(await engine.run(runId)).toEqual({ status: "succeeded", reason: undefined })
    expect(path(runId)).toEqual(["start", "big", "no"])
  })

  it("loops back on a failing gate until it passes", async () => {
    const runId = engine.start(retryFlow(3, 3), {})

    expect((await engine.run(runId)).status).toBe("succeeded")
    expect(path(runId)).toEqual(["start", "work", "gate", "work", "gate", "work", "gate", "done"])
  })

  it("is stuck when a loop edge reaches its limit", async () => {
    const runId = engine.start(retryFlow(99, 2), {})
    const outcome = await engine.run(runId)

    expect(outcome).toEqual({ status: "stuck", reason: "g-fail reached its limit of 2" })
    expect(path(runId).filter(id => id === "gate")).toHaveLength(3)
  })

  it("renders templates into command arguments", async () => {
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "write", type: "script", label: "Write", cmd: node("require('fs').writeFileSync('out', process.argv[1])").concat("{{trigger.issue.key}}"), ...at },
      ],
      [{ id: "s-w", from: "start", to: "write" }],
    )
    const runId = engine.start(f, { issue: { key: "FL0-7" } })
    await engine.run(runId)

    expect(readFileSync(join(workspace, "out"), "utf8")).toBe("FL0-7")
  })

  it("fails the run when a script exits non-zero", async () => {
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "boom", type: "script", label: "Boom", cmd: node("console.error('nope');process.exit(2)"), ...at },
      ],
      [{ id: "s-b", from: "start", to: "boom" }],
    )
    const outcome = await engine.run(engine.start(f, {}))

    expect(outcome.status).toBe("failed")
    expect(outcome.reason).toContain("boom: exited 2")
  })

  it("waits for every input on an all-join", async () => {
    writeFileSync(join(workspace, "seen"), "")
    const mark = (id: string) => node(`require('fs').appendFileSync('seen','${id} ')`)
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "a", type: "script", label: "A", cmd: mark("a"), ...at },
        { id: "b", type: "script", label: "B", cmd: mark("b"), ...at },
        { id: "join", type: "script", label: "Join", cmd: mark("join"), join: "all", ...at },
      ],
      [
        { id: "s-a", from: "start", to: "a" },
        { id: "s-b", from: "start", to: "b" },
        { id: "a-j", from: "a", to: "join" },
        { id: "b-j", from: "b", to: "join" },
      ],
    )
    await engine.run(engine.start(f, {}))

    expect(readFileSync(join(workspace, "seen"), "utf8").trim()).toBe("a b join")
  })

  it("stops before a node once the run budget is spent", async () => {
    const costly = { run: async () => ({ kind: "finished" as const, output: null, costUsd: 3 }) }
    engine = new Engine({ log, executors: { ...basicExecutors, script: costly }, workspaces: new SharedFolder(workspace) })
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "one", type: "script", label: "One", cmd: node("0"), ...at },
        { id: "two", type: "script", label: "Two", cmd: node("0"), ...at },
      ],
      [
        { id: "s-1", from: "start", to: "one" },
        { id: "one-two", from: "one", to: "two" },
      ],
      2,
    )
    const runId = engine.start(f, {})

    expect(await engine.run(runId)).toEqual({ status: "stopped", reason: "run budget of $2 spent" })
    expect(path(runId)).toEqual(["start", "one"])
  })

  describe("failure edges", () => {
    const trigger = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
    const boom = { id: "boom", type: "script", label: "Boom", cmd: node("console.error('nope');process.exit(2)"), ...at }
    // Writes its argument to a file, so a test can read what a template rendered to.
    const record = (id: string, text: string) => ({ id, type: "script", label: id, cmd: node(`require('fs').writeFileSync('${id}', process.argv[1])`).concat(text), ...at })
    const read = (file: string) => readFileSync(join(workspace, file), "utf8")

    it("takes a failed script's failure edge, passing on its reason and kind", async () => {
      const f = flow(
        [trigger, boom, record("tell", "{{nodes.boom.output.kind}}|{{nodes.boom.output.reason}}"), record("next", "x")],
        [
          { id: "s-b", from: "start", to: "boom" },
          { id: "b-next", from: "boom", to: "next" },
          { id: "b-tell", from: "boom", to: "tell", on: "failure", when: 'output.kind = "script"' },
        ],
      )
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "succeeded", reason: undefined })
      expect(path(runId)).toEqual(["start", "boom", "tell"])
      expect(read("tell")).toMatch(/^script\|exited 2: nope/)
      expect(log.read(runId).find(e => e.kind === "node.failed")).toMatchObject({ nodeId: "boom", cause: "script" })
    })

    it("skips failure edges when the node succeeds", async () => {
      const ok = { id: "ok", type: "script", label: "Ok", cmd: node("0"), ...at }
      const f = flow(
        [trigger, ok, record("next", "x"), record("tell", "x")],
        [{ id: "s-o", from: "start", to: "ok" }, { id: "o-next", from: "ok", to: "next" }, { id: "o-tell", from: "ok", to: "tell", on: "failure" }],
      )
      const runId = engine.start(f, {})

      expect((await engine.run(runId)).status).toBe("succeeded")
      expect(path(runId)).toEqual(["start", "ok", "next"])
    })

    it("gives a node with no executor its type's kind", async () => {
      engine = new Engine({ log, executors: { trigger: basicExecutors.trigger!, script: basicExecutors.script! }, workspaces: new SharedFolder(workspace) })
      const f = flow(
        [trigger, { id: "save", type: "store", label: "Save", adapter: "jira", op: "comment", ...at }, record("tell", "{{nodes.save.output.kind}}")],
        [{ id: "s-s", from: "start", to: "save" }, { id: "s-tell", from: "save", to: "tell", on: "failure", when: 'output.kind = "adapter"' }],
      )

      expect((await engine.run(engine.start(f, {}))).status).toBe("succeeded")
      expect(read("tell")).toBe("adapter")
    })

    it("keeps the node's reason when its failure edge is at its limit", async () => {
      const f = flow([trigger, boom], [{ id: "s-b", from: "start", to: "boom" }, { id: "boom-retry", from: "boom", to: "boom", on: "failure", maxTraversals: 1 }])
      const outcome = await engine.run(engine.start(f, {}))

      expect(outcome.status).toBe("stuck")
      expect(outcome.reason).toMatch(/^boom: exited 2: nope[\s\S]*; boom-retry reached its limit of 1$/)
    })

    it("still fails the run when the node has no failure edge", async () => {
      const f = flow([trigger, boom, record("next", "x")], [{ id: "s-b", from: "start", to: "boom" }, { id: "b-next", from: "boom", to: "next" }])
      const outcome = await engine.run(engine.start(f, {}))

      expect(outcome.status).toBe("failed")
      expect(outcome.reason).toMatch(/^boom: exited 2: nope/)
    })

    it("fails the run with the node's reason when no failure edge's condition holds", async () => {
      const f = flow(
        [trigger, boom, record("tell", "x")],
        [{ id: "s-b", from: "start", to: "boom" }, { id: "b-tell", from: "boom", to: "tell", on: "failure", when: 'output.kind = "adapter"' }],
      )
      const runId = engine.start(f, {})
      const outcome = await engine.run(runId)

      expect(outcome.status).toBe("failed")
      expect(outcome.reason).toMatch(/^boom: exited 2/)
      expect(path(runId)).toEqual(["start", "boom"])
    })

    it("routes a failed agent on its SDK stop reason", async () => {
      const agent = { run: async () => ({ kind: "failed" as const, reason: "ran out of turns", cause: "agent:error_max_turns" }) }
      engine = new Engine({ log, executors: { ...basicExecutors, agent }, workspaces: new SharedFolder(workspace) })
      const f = flow(
        [trigger, { id: "build", type: "agent", label: "Build", prompt: "go", output: {}, ...at }, record("tell", "{{nodes.build.output.kind}}")],
        [{ id: "s-b", from: "start", to: "build" }, { id: "b-tell", from: "build", to: "tell", on: "failure", when: 'output.kind = "agent:error_max_turns"' }],
      )
      const runId = engine.start(f, {})

      expect((await engine.run(runId)).status).toBe("succeeded")
      expect(read("tell")).toBe("agent:error_max_turns")
    })

    it("gives a thrown failure the node's kind", async () => {
      const store = { run: async () => { throw new Error("connection refused") } }
      engine = new Engine({ log, executors: { ...basicExecutors, store }, workspaces: new SharedFolder(workspace) })
      const f = flow(
        [trigger, { id: "save", type: "store", label: "Save", adapter: "jira", op: "comment", ...at }, record("tell", "{{nodes.save.output.kind}}")],
        [{ id: "s-s", from: "start", to: "save" }, { id: "s-tell", from: "save", to: "tell", on: "failure" }],
      )

      expect((await engine.run(engine.start(f, {}))).status).toBe("succeeded")
      expect(read("tell")).toBe("adapter")
    })

    it("takes the run failure edge once the run budget is spent", async () => {
      const costly = { run: async () => ({ kind: "finished" as const, output: null, costUsd: 3 }) }
      engine = new Engine({ log, executors: { ...basicExecutors, script: costly, gate: basicExecutors.gate! }, workspaces: new SharedFolder(workspace) })
      const f = flow(
        [trigger, { id: "one", type: "script", label: "One", cmd: node("0"), ...at }, { id: "two", type: "script", label: "Two", cmd: node("0"), ...at },
          { id: "tell", type: "gate", label: "Tell", cmd: node("require('fs').writeFileSync('tell', process.argv[1])").concat("{{run.failure.kind}}"), ...at }],
        [
          { id: "s-1", from: "start", to: "one" },
          { id: "one-two", from: "one", to: "two" },
          { id: "run-tell", from: "run", to: "tell", on: "failure", when: 'output.kind = "run:budget"' },
        ],
        2,
      )
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "stopped", reason: "run budget of $2 spent" })
      expect(path(runId)).toEqual(["start", "one", "tell"])
      expect(read("tell")).toBe("run:budget")
    })

    it("takes the run failure edge when a loop is used up", async () => {
      const loop = retryFlow(99, 2)
      const f = Flow.parse({ ...loop, nodes: [...loop.nodes, record("tell", "{{run.failure.kind}}|{{run.failure.reason}}")], edges: [...loop.edges, { id: "run-tell", from: "run", to: "tell", on: "failure" }] })
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "stuck", reason: "g-fail reached its limit of 2" })
      expect(path(runId).at(-1)).toBe("tell")
      expect(read("tell")).toBe("run:max_traversals|g-fail reached its limit of 2")
    })

    it("takes the run failure edge only once", async () => {
      const loop = retryFlow(99, 1)
      const f = Flow.parse({
        ...loop,
        nodes: [...loop.nodes, { id: "again", type: "gate", label: "Again", cmd: node("process.exit(1)"), ...at }],
        edges: [...loop.edges, { id: "run-again", from: "run", to: "again", on: "failure" }, { id: "again-self", from: "again", to: "again", when: "output.exitCode != 0", maxTraversals: 1 }],
      })
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "stuck", reason: "again-self reached its limit of 1" })
      expect(path(runId).filter(id => id === "again")).toHaveLength(2)
    })
  })

  describe("node logs", () => {
    const talker: Executor<"agent"> = {
      async run(_node, ctx) {
        ctx.log?.({ kind: "text", text: "looking" })
        ctx.log?.({ kind: "tool", tool: "Read", input: "{}" })
        ctx.log?.({ kind: "tool-result", tool: "Read", text: "missing", error: true })

        return { kind: "finished", output: { ok: true } }
      },
    }
    const talkFlow = () =>
      flow(
        [
          { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
          { id: "think", type: "agent", label: "Think", prompt: "go", output: {}, ...at },
          { id: "say", type: "script", label: "Say", cmd: node("console.log('hi')"), ...at },
        ],
        [
          { id: "s-t", from: "start", to: "think" },
          { id: "t-s", from: "think", to: "say" },
        ],
      )

    it("records each entry a node logs as a node.log event between its start and finish", async () => {
      engine = new Engine({ log, executors: { ...basicExecutors, agent: talker }, workspaces: new SharedFolder(workspace) })
      const runId = engine.start(talkFlow(), {})

      expect(await engine.run(runId)).toMatchObject({ status: "succeeded" })
      const mine = log.read(runId).filter(e => "nodeId" in e && e.nodeId === "think").map(e => (e.kind === "node.log" ? e.entry : e.kind))
      expect(mine).toEqual(["node.started", { kind: "text", text: "looking" }, { kind: "tool", tool: "Read", input: "{}" }, { kind: "tool-result", tool: "Read", text: "missing", error: true }, "node.finished"])
      expect(log.read(runId)).toContainEqual(expect.objectContaining({ kind: "node.log", nodeId: "say", entry: { kind: "output", stream: "stdout", text: "hi" } }))
    })

    it("folds the same state with or without the log events", async () => {
      engine = new Engine({ log, executors: { ...basicExecutors, agent: talker }, workspaces: new SharedFolder(workspace) })
      const f = talkFlow()
      const runId = engine.start(f, {})
      await engine.run(runId)

      const events = log.read(runId)
      const withLogs = new RunState(f, runId, events)
      const without = new RunState(f, runId, events.filter(e => e.kind !== "node.log"))
      expect(withLogs.data()).toEqual(without.data())
      expect(withLogs.ready()).toEqual(without.ready())
      expect(withLogs.spentUsd).toBe(without.spentUsd)
    })
  })
})
