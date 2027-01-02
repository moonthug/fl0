import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FLOW_FORMAT, Flow, maskSecrets } from "@fl0/graph"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { createItsaplan, createRocketChat, RocketChatClient } from "@fl0/adapters"
import { fakeChannel, fakePlan, fakeRocketChat, type FakeChannel } from "@fl0/adapters/testing"
import { Engine, LetGo, NotWaitingError, portOfResult } from "./engine.ts"
import { MemoryEventLog } from "./events.ts"
import type { Executor } from "./executor.ts"
import { basicExecutors } from "./executors/basic.ts"
import { channelRegistry, HumanExecutor, uiChannel } from "./executors/human.ts"
import { JudgeExecutor } from "./executors/judge.ts"
import { RunState } from "./state.ts"
import { SharedFolder } from "./workspaces.ts"

const node = (cmd: string) => ["node", "-e", cmd]
const at = { x: 0, y: 0 }

// Exits 1 until it has been called `passOn` times; the count lives in a file in the workspace.
const flaky = (passOn: number) =>
  node(`const f='count';const fs=require('fs');const n=(fs.existsSync(f)?+fs.readFileSync(f,'utf8'):0)+1;fs.writeFileSync(f,String(n));process.exit(n>=${passOn}?0:1)`)

function flow(nodes: unknown[], edges: unknown[], budgetUsd = 5, policy: Record<string, unknown> = {}) {
  return Flow.parse({ id: "test", name: "Test", version: 1, policy: { budgetUsd, ...policy }, nodes, edges })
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
      { id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } },
      { id: "w-g", from: { node: "work", port: "out" }, to: { node: "gate", port: "in" } },
      { id: "g-fail", from: { node: "gate", port: "fail" }, to: { node: "work", port: "in" }, maxTraversals },
      { id: "g-pass", from: { node: "gate", port: "pass" }, to: { node: "done", port: "in" } },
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

  it("names the graph a Run started on by the hash it is given, and leaves it out when there is none", () => {
    const f = retryFlow(1, 1)
    const named = engine.start(f, {}, { flowHash: "77d2e0a1b2c3" })
    const unnamed = engine.start(f, {})

    expect(log.read(named)[0]).toMatchObject({ kind: "run.started", flowHash: "77d2e0a1b2c3" })
    expect(log.read(unnamed)[0]).not.toHaveProperty("flowHash")
  })

  it("records the title its Flow gives a Run as it starts, and none that fills in as nothing", () => {
    const f = { ...retryFlow(1, 1), runTitle: "{{trigger.customer}} report" }
    const named = engine.start(f, { customer: "Acme" })
    const blank = engine.start({ ...f, runTitle: "{{trigger.customer}}" }, {})

    expect(log.read(named)[0]).toMatchObject({ kind: "run.started", title: "Acme report" })
    expect(log.read(blank)[0]).not.toHaveProperty("title")
  })

  it("takes the same path to the same outcome whether or not the Flow has notes, which the engine ignores (ADR 0036)", async () => {
    // Each Run in a workspace of its own, so the gate's count starts again.
    const runOf = async (f: Flow) => {
      const own = new MemoryEventLog()
      const e = new Engine({ log: own, executors: basicExecutors, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-engine-"))) })
      const runId = e.start(f, {})
      const outcome = await e.run(runId)

      return { outcome, events: own.read(runId).flatMap(ev => (ev.kind.startsWith("node.") && "nodeId" in ev ? [`${ev.kind} ${ev.nodeId}`] : [])) }
    }
    const plain = retryFlow(2, 3)
    const noted = { ...plain, notes: [{ id: "loop", x: 0, y: 0, width: 400, height: 200, text: "Retries the gate **3** times.", color: "blue" as const }] }
    const [without, with_] = [await runOf(plain), await runOf(noted)]

    expect(without.outcome.status).toBe("succeeded")
    expect(without.events).toContain("node.started gate")
    expect(with_).toEqual(without)
  })

  describe("judge decisions", () => {
    const judged = (choice: string, reasoning: string) => {
      const prompts: string[] = []
      const judge = new JudgeExecutor({
        query: async function* ({ prompt }) {
          prompts.push(prompt)
          yield { type: "result", subtype: "success", session_id: "s1", total_cost_usd: 0.02, structured_output: { choice, reasoning } } as never
        },
      })
      engine = new Engine({ log, executors: { ...basicExecutors, decision: judge }, workspaces: new SharedFolder(workspace) })

      return prompts
    }
    const judgeFlow = () => flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "judge", type: "decision", label: "Judge", mode: "judge", rubric: "Is {{trigger.title}} small enough to build?", ...at },
        { id: "build", type: "end", label: "Build", ...at },
        { id: "park", type: "end", label: "Park", ...at },
      ],
      [
        { id: "s-j", from: { node: "start", port: "out" }, to: { node: "judge", port: "in" } },
        { id: "j-yes", from: { node: "judge", port: "yes" }, to: { node: "build", port: "in" } },
        { id: "j-no", from: { node: "judge", port: "no" }, to: { node: "park", port: "in" } },
      ],
    )

    // As the canvas draws them: a port and its label, no `when`, since `output = true` is never true of a judge's { choice, reasoning }.
    it.each([
      ["yes", "build"],
      ["no", "park"],
    ])("takes the %s edge of a judge decision that has only a port and a label", async (choice, end) => {
      judged(choice, "one file and a test")
      const drawn = judgeFlow()
      const labelled = { ...drawn, edges: drawn.edges.map(e => (e.from.node === "judge" ? { ...e, label: e.from.port } : e)) }
      const runId = engine.start(labelled, { title: "PROJ-41" })

      expect(await engine.run(runId)).toEqual({ status: "succeeded", reason: undefined })
      expect(path(runId)).toEqual(["start", "judge", end])
    })

    it("takes neither edge of a judge decision when each restates its port in a when", async () => {
      judged("yes", "one file and a test")
      const drawn = judgeFlow()
      const restated = { ...drawn, edges: drawn.edges.map(e => (e.from.node === "judge" ? { ...e, when: e.from.port === "yes" ? "output = true" : "output = false" } : e)) }
      const runId = engine.start(restated, { title: "PROJ-41" })

      expect((await engine.run(runId)).status).toBe("stuck")
    })

    it.each([
      ["yes", "build"],
      ["no", "park"],
    ])("routes the run on the %s Port the judge chose, and records its reasoning and cost", async (choice, end) => {
      const prompts = judged(choice, "one file and a test")
      const runId = engine.start(judgeFlow(), { title: "FL0-41" })

      expect(await engine.run(runId)).toEqual({ status: "succeeded", reason: undefined })
      expect(path(runId)).toEqual(["start", "judge", end])
      expect(prompts[0]).toContain("Is FL0-41 small enough to build?")
      expect(log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "judge")).toMatchObject({ port: choice, output: { choice, reasoning: "one file and a test" }, costUsd: 0.02 })

      const state = new RunState(judgeFlow(), runId, log.read(runId))
      expect(state.spentUsd).toBe(0.02)
      expect(state.data().nodes.judge!.output).toEqual({ choice, reasoning: "one file and a test" })
    })

    it("reads a judge's Port from its choice, and an expr decision's from its truth", async () => {
      expect(await portOfResult({ type: "decision", mode: "judge" }, { choice: "no", reasoning: "too big" })).toBe("no")
      expect(await portOfResult({ type: "decision", mode: "judge" }, { choice: "yes", reasoning: "small" })).toBe("yes")
      expect(await portOfResult({ type: "decision", mode: "expr" }, { choice: "no" })).toBe("yes")
      expect(await portOfResult({ type: "decision", mode: "expr" }, false)).toBe("no")
    })
  })

  it("runs each executor call inside the node scope it was given", async () => {
    const seen: string[] = []
    let current: string | undefined
    const probe: Executor<"script"> = { run: async () => (seen.push(`ran in ${current}`), { kind: "finished", output: {} }) }
    const nodeScope = (runId: string, nodeId: string) => <T>(fn: () => T): T => {
      current = `${runId}/${nodeId}`
      try {
        return fn()
      } finally {
        current = undefined
      }
    }
    const scoped = new Engine({ log, executors: { ...basicExecutors, script: probe }, workspaces: new SharedFolder(workspace), nodeScope })
    const runId = scoped.start(flow([{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, { id: "work", type: "script", label: "Work", cmd: node("0"), ...at }], [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }]), {})

    expect((await scoped.run(runId)).status).toBe("succeeded")
    expect(seen).toEqual([`ran in ${runId}/work`])
  })

  describe("an End", () => {
    const start = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
    const script = (id: string, out = "") => ({ id, type: "script", label: id, cmd: node(`process.stdout.write('${out}')`), ...at })
    const end = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "end", label: id, ...at, ...extra })
    const finished = (runId: string, nodeId: string) => log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === nodeId)
    const runFinished = (runId: string) => log.read(runId).find(e => e.kind === "run.finished")!

    it("finishes the run succeeded only after both parallel branches reach their succeeded Ends", async () => {
      const f = flow(
        [start, script("a"), script("b"), end("end-a"), end("end-b")],
        [
          { id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "s-b", from: { node: "start", port: "out" }, to: { node: "b", port: "in" } },
          { id: "a-e", from: { node: "a", port: "out" }, to: { node: "end-a", port: "in" } }, { id: "b-e", from: { node: "b", port: "out" }, to: { node: "end-b", port: "in" } },
        ],
      )
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "succeeded", reason: undefined })
      const ends = ["end-a", "end-b"].map(id => finished(runId, id)!)
      expect(ends.map(e => e.kind === "node.finished" && e.output)).toEqual([{ outcome: "succeeded" }, { outcome: "succeeded" }])
      expect(runFinished(runId).seq).toBeGreaterThan(Math.max(...ends.map(e => e.seq)))
    })

    it("lets other branches finish after a failed End, then fails the run with its rendered reason", async () => {
      const f = flow(
        // one waits so the failed End is always reached first; both branches spawn real processes, and on a slow machine either could win.
        [start, script("bad", "disk full"), end("stop", { outcome: "failed", reason: "{{nodes.bad.output.stdout}} broke" }), { ...script("one"), cmd: node("setTimeout(() => {}, 500)") }, script("two"), end("done")],
        [
          { id: "s-bad", from: { node: "start", port: "out" }, to: { node: "bad", port: "in" } }, { id: "bad-stop", from: { node: "bad", port: "out" }, to: { node: "stop", port: "in" } },
          { id: "s-one", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } }, { id: "one-two", from: { node: "one", port: "out" }, to: { node: "two", port: "in" } }, { id: "two-done", from: { node: "two", port: "out" }, to: { node: "done", port: "in" } },
        ],
      )
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "failed", reason: "disk full broke" })
      const stop = finished(runId, "stop")!
      expect(stop.kind === "node.finished" && stop.output).toEqual({ outcome: "failed", reason: "disk full broke" })
      expect(stop.kind === "node.finished" && stop.port).toBeUndefined()
      expect(finished(runId, "two")!.seq).toBeGreaterThan(stop.seq)
      expect(finished(runId, "done")).toBeDefined()
      expect(runFinished(runId)).toMatchObject({ status: "failed", reason: "disk full broke" })
    })

    it("takes its reason from the first failed End reached when several fail", async () => {
      const f = flow(
        [start, end("first", { outcome: "failed", reason: "first" }), script("x"), end("second", { outcome: "failed", reason: "second" })],
        [{ id: "s-f", from: { node: "start", port: "out" }, to: { node: "first", port: "in" } }, { id: "s-x", from: { node: "start", port: "out" }, to: { node: "x", port: "in" } }, { id: "x-s", from: { node: "x", port: "out" }, to: { node: "second", port: "in" } }],
      )

      expect(await engine.run(engine.start(f, {}))).toEqual({ status: "failed", reason: "first" })
    })

    it("closes its branch with no reason", async () => {
      const f = flow([start, end("done")], [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }])
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "succeeded", reason: undefined })
      const done = finished(runId, "done")!
      expect(done.kind === "node.finished" && done.output).toEqual({ outcome: "succeeded", reason: undefined })
      expect(done.kind === "node.finished" && done.costUsd).toBe(0)
    })

    it("leaves a run failed over by its error port with the status it failed over with", async () => {
      const f = flow(
        [start, { id: "boom", type: "script", label: "Boom", cmd: node("process.exit(3)"), ...at }, script("tell"), end("told")],
        [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "boom", port: "in" } }, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }, { id: "t-e", from: { node: "tell", port: "out" }, to: { node: "told", port: "in" } }],
      )
      const runId = engine.start(f, {})
      const outcome = await engine.run(runId)

      expect(outcome.status).toBe("failed")
      expect(outcome.reason).toMatch(/^boom: /)
      expect(finished(runId, "told")).toBeDefined()
    })
  })

  it("takes the branch whose condition holds", async () => {
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "big", type: "decision", label: "Big?", mode: "expr", expr: "trigger.size > 10", ...at },
        { id: "yes", type: "script", label: "Yes", cmd: node("0"), ...at },
        { id: "no", type: "script", label: "No", cmd: node("0"), ...at },
      ],
      [
        { id: "s-b", from: { node: "start", port: "out" }, to: { node: "big", port: "in" } },
        { id: "b-yes", from: { node: "big", port: "yes" }, to: { node: "yes", port: "in" } },
        { id: "b-no", from: { node: "big", port: "no" }, to: { node: "no", port: "in" } },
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

  it("lets an edge's when read how often another edge was taken, so a loop can branch off once its tries run out", async () => {
    const loop = retryFlow(99, 2)
    const f = Flow.parse({
      ...loop,
      nodes: [...loop.nodes, { id: "out", type: "script", label: "Out", cmd: node("0"), ...at }],
      edges: [
        ...loop.edges.map(e => (e.id === "g-fail" ? { ...e, from: { ...e.from, port: "fail" }, when: "edges.`g-fail`.traversals < 2" } : e)),
        { id: "g-out", from: { node: "gate", port: "fail" }, to: { node: "out", port: "in" }, when: "edges.`g-fail`.traversals >= 2" },
      ],
    })
    const runId = engine.start(f, {})

    expect((await engine.run(runId)).status).toBe("succeeded")
    expect(path(runId)).toEqual(["start", "work", "gate", "work", "gate", "work", "gate", "out"])
  })

  it("renders templates into command arguments", async () => {
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "write", type: "script", label: "Write", cmd: node("require('fs').writeFileSync('out', process.argv[1])").concat("{{trigger.issue.key}}"), ...at },
      ],
      [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "write", port: "in" } }],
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
      [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "boom", port: "in" } }],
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
        { id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } },
        { id: "s-b", from: { node: "start", port: "out" }, to: { node: "b", port: "in" } },
        { id: "a-j", from: { node: "a", port: "out" }, to: { node: "join", port: "in" } },
        { id: "b-j", from: { node: "b", port: "out" }, to: { node: "join", port: "in" } },
      ],
    )
    await engine.run(engine.start(f, {}))

    // a and b run side by side, so only the join's place is fixed.
    const seen = readFileSync(join(workspace, "seen"), "utf8").trim().split(" ")
    expect(seen.slice(0, 2).sort()).toEqual(["a", "b"])
    expect(seen.slice(2)).toEqual(["join"])
  })

  it("records why a stopped run was stopped, from the abort reason", async () => {
    const runId = engine.start(flow([{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, { id: "work", type: "script", label: "Work", cmd: node("0"), ...at }], [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }]), {})
    const controller = new AbortController()
    controller.abort("stopped by alice")

    expect(await engine.run(runId, controller.signal)).toEqual({ status: "stopped", reason: "stopped by alice" })
    expect(log.read(runId).at(-1)).toMatchObject({ kind: "run.finished", status: "stopped", reason: "stopped by alice" })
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
        { id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } },
        { id: "one-two", from: { node: "one", port: "out" }, to: { node: "two", port: "in" } },
      ],
      2,
    )
    const runId = engine.start(f, {})

    expect(await engine.run(runId)).toEqual({ status: "stopped", reason: "run budget of $2 spent" })
    expect(path(runId)).toEqual(["start", "one"])
  })

  describe("recording each attempt's input", () => {
    const start = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
    const started = (runId: string, nodeId: string) => log.read(runId).filter(e => e.kind === "node.started" && e.nodeId === nodeId) as Extract<ReturnType<MemoryEventLog["read"]>[number], { kind: "node.started" }>[]
    const agent = { run: async () => ({ kind: "finished" as const, output: { done: true }, costUsd: 0 }) }

    it("puts an agent's filled-in prompt and its refs on node.started", async () => {
      engine = new Engine({ log, executors: { ...basicExecutors, agent }, workspaces: new SharedFolder(workspace) })
      const build = { id: "build", type: "agent", label: "Build", prompt: "Build {{trigger.ticket}}", output: {}, ...at }
      const runId = engine.start(flow([start, build], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }]), { ticket: "PROJ-12" })
      await engine.run(runId)

      expect(started(runId, "build")[0]!.input?.fields.prompt).toEqual({ template: "Build {{trigger.ticket}}", value: "Build PROJ-12", refs: [{ ref: "trigger.ticket", value: "PROJ-12" }] })
    })

    it("gives each attempt its own input, so a second attempt shows the feedback the first got", async () => {
      let checks = 0
      const gate = { run: async () => ({ kind: "finished" as const, output: { exitCode: ++checks === 1 ? 1 : 0, stderr: checks === 1 ? "lint: 3 errors" : "" }, costUsd: 0 }) }
      engine = new Engine({ log, executors: { ...basicExecutors, agent, gate }, workspaces: new SharedFolder(workspace) })
      const f = flow(
        [start, { id: "build", type: "agent", label: "Build", prompt: "Fix: {{nodes.check.output.stderr}}", output: {}, ...at }, { id: "check", type: "gate", label: "Check", cmd: ["lint"], ...at }],
        [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "b-c", from: { node: "build", port: "out" }, to: { node: "check", port: "in" } }, { id: "c-b", from: { node: "check", port: "fail" }, to: { node: "build", port: "in" }, maxTraversals: 1 }],
      )
      const runId = engine.start(f, {})
      await engine.run(runId)

      expect(started(runId, "build").map(e => e.input?.fields.prompt?.value)).toEqual(["Fix: ", "Fix: lint: 3 errors"])
    })

    it("gives a retried attempt the Run's data as it stands then, so it records a value the first attempt didn't have", async () => {
      const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
      const script = { run: async () => (await wait(10), { kind: "finished" as const, output: { note: "use pnpm" }, costUsd: 0 }) }
      let tries = 0
      // The first attempt fails only once the parallel branch has finished, so the second starts with its output in the Run's data.
      const shaky = {
        run: async (_n: unknown, ctx: { runId: string }) => {
          if (++tries > 1) return { kind: "finished" as const, output: true, costUsd: 0 }
          while (!log.read(ctx.runId).some(e => e.kind === "node.finished" && e.nodeId === "side")) await wait(5)

          return { kind: "failed" as const, reason: "flaky", cause: "agent" }
        },
      }
      engine = new Engine({ log, executors: { ...basicExecutors, script, agent: shaky }, workspaces: new SharedFolder(workspace), sleep: async () => {} })
      const build = { id: "build", type: "agent", label: "Build", prompt: "Build: {{nodes.side.output.note}}", output: {}, retry: { maxAttempts: 2, intervalSec: 0, on: ["agent"] }, ...at }
      const side = { id: "side", type: "script", label: "Side", cmd: ["x"], ...at }
      const runId = engine.start(flow([start, build, side], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "s-s", from: { node: "start", port: "out" }, to: { node: "side", port: "in" } }]), {})
      await engine.run(runId)

      expect(started(runId, "build").map(e => e.input?.fields.prompt?.value)).toEqual(["Build: ", "Build: use pnpm"])
    })

    it("records the limits in force for the Run, not only the Flow's", async () => {
      engine = new Engine({ log, executors: { ...basicExecutors, agent }, workspaces: new SharedFolder(workspace) })
      const build = { id: "build", type: "agent", label: "Build", prompt: "go", output: {}, budgetUsd: 1, ...at }
      const runId = engine.start(flow([start, build], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }]), {})
      log.append({ kind: "run.limits", runId, nodes: { build: { budgetUsd: 3, maxAttempts: 4 } }, by: "test" })
      await engine.run(runId)

      expect(started(runId, "build")[0]!.input?.settings).toMatchObject({ budgetUsd: 3, maxAttempts: 4 })
    })

    it("masks a secret in the Run's data, and never records an env value", async () => {
      process.env.ZZ_ENGINE_SENTINEL = "env-value-71c2"
      try {
        engine = new Engine({ log, executors: { ...basicExecutors, agent }, workspaces: new SharedFolder(workspace), mask: text => maskSecrets(text, ["hunter22"]) })
        const build = { id: "build", type: "agent", label: "Build", prompt: "Use {{trigger.token}} and {{trigger.pass}}", output: {}, ...at }
        const runId = engine.start(flow([start, build], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }]), { token: "ghp_abcdefghijklmnopqrstuvwxyz0123", pass: "hunter22" })
        await engine.run(runId)
        const input = started(runId, "build")[0]!.input!

        expect(input.fields.prompt!.value).toBe("Use **** and ****")
        // An inherited name is counted, not listed.
        expect(input.inherited).toBeGreaterThan(0)
        expect(JSON.stringify(input)).not.toMatch(/ghp_abc|hunter22|env-value-71c2|ZZ_ENGINE_SENTINEL/)
      } finally {
        delete process.env.ZZ_ENGINE_SENTINEL
      }
    })
  })

  describe("spending inside the run budget", () => {
    const start = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
    const spend = (id: string) => ({ id, type: "script", label: id, cmd: node("0"), ...at })
    const agentNode = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "agent", label: id, prompt: "go", output: {}, ...at, ...extra })
    // A script that costs what the test says, and an agent that records the budget it was offered.
    const stubs = (scriptCostUsd: number, agentCostUsd = 0, scriptFails = false) => {
      const offered: number[] = []
      const script = { run: async () => (scriptFails ? { kind: "failed" as const, reason: "boom", costUsd: scriptCostUsd } : { kind: "finished" as const, output: null, costUsd: scriptCostUsd }) }
      const agent = { run: async (_n: unknown, ctx: { remainingUsd: number }) => (offered.push(ctx.remainingUsd), { kind: "finished" as const, output: true, costUsd: agentCostUsd }) }
      engine = new Engine({ log, executors: { ...basicExecutors, script, agent, decision: agent }, workspaces: new SharedFolder(workspace) })

      return offered
    }

    it("doesn't start an agent with less than minNodeUsd left, and stops the run saying why", async () => {
      const offered = stubs(4.5)
      const f = flow([start, spend("one"), agentNode("build", { budgetUsd: 2 })], [{ id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } }, { id: "one-build", from: { node: "one", port: "out" }, to: { node: "build", port: "in" } }], 5, { minNodeUsd: 1 })
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "stopped", reason: "build not started: $0.50 left of the $5 run budget, below $1" })
      expect(offered).toEqual([])
      expect(path(runId)).toEqual(["start", "one"])
    })

    it("doesn't retry an agent once its failed attempt leaves too little for another", async () => {
      const offered: number[] = []
      const script = { run: async () => ({ kind: "finished" as const, output: null, costUsd: 11 }) }
      const agent = { run: async (_n: unknown, ctx: { remainingUsd: number }) => (offered.push(ctx.remainingUsd), { kind: "failed" as const, reason: "flaky", cause: "agent", costUsd: 1 }) }
      engine = new Engine({ log, executors: { ...basicExecutors, script, agent }, workspaces: new SharedFolder(workspace), sleep: async () => {} })
      const build = agentNode("build", { retry: { maxAttempts: 3, intervalSec: 0, on: ["agent"] } })
      const runId = engine.start(flow([start, spend("one"), build], [{ id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } }, { id: "one-build", from: { node: "one", port: "out" }, to: { node: "build", port: "in" } }], 13), {})

      expect(await engine.run(runId)).toEqual({ status: "stopped", reason: "build not started: $1.00 left of the $13 run budget, all of it in the $1.30 reserve" })
      expect(offered).toHaveLength(1)
      expect(path(runId)).toEqual(["start", "one", "build"])
      expect(log.read(runId).filter(e => e.kind === "node.retrying")).toHaveLength(0)
      expect(log.read(runId).find(e => e.kind === "node.failed")).toMatchObject({ nodeId: "build", costUsd: 1 })
    })

    it("retries the run's fallback agent, though the budget that stopped the run leaves too little to start one", async () => {
      const offered: number[] = []
      const script = { run: async () => ({ kind: "finished" as const, output: null, costUsd: 4.5 }) }
      const agent = {
        run: async (_n: unknown, ctx: { remainingUsd: number }) => {
          offered.push(ctx.remainingUsd)

          return offered.length === 1 ? { kind: "failed" as const, reason: "flaky", cause: "agent", costUsd: 0.25 } : { kind: "finished" as const, output: true, costUsd: 0 }
        },
      }
      engine = new Engine({ log, executors: { ...basicExecutors, script, agent }, workspaces: new SharedFolder(workspace), sleep: async () => {} })
      const fallback = agentNode("fallback", { retry: { maxAttempts: 2, intervalSec: 0, on: ["agent"] } })
      const f = flow(
        [start, spend("one"), agentNode("build"), fallback],
        [{ id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } }, { id: "one-build", from: { node: "one", port: "out" }, to: { node: "build", port: "in" } }, { id: "run-fb", from: { node: "run", port: "error" }, to: { node: "fallback", port: "in" } }],
        5,
      )
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "stopped", reason: "build not started: $0.50 left of the $5 run budget, below $1" })
      expect(offered).toEqual([0.5, 0.25])
      expect(log.read(runId).filter(e => e.kind === "node.retrying")).toHaveLength(1)
    })

    it("takes the run's error edge when it doesn't start a node", async () => {
      stubs(4.5)
      const f = flow(
        [start, spend("one"), agentNode("build"), spend("tell")],
        [{ id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } }, { id: "one-build", from: { node: "one", port: "out" }, to: { node: "build", port: "in" } }, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" }, when: 'output.kind = "run:budget"' }],
        5,
      )
      const runId = engine.start(f, {})

      expect((await engine.run(runId)).status).toBe("stopped")
      expect(path(runId)).toEqual(["start", "one", "tell"])
    })

    it("doesn't start a judge decision with less than minNodeUsd left", async () => {
      const offered = stubs(4.5)
      const judge = { id: "judge", type: "decision", label: "Judge", mode: "judge", rubric: "good?", ...at }
      const f = flow([start, spend("one"), judge], [{ id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } }, { id: "one-judge", from: { node: "one", port: "out" }, to: { node: "judge", port: "in" } }], 5)
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "stopped", reason: "judge not started: $0.50 left of the $5 run budget, below $1" })
      expect(offered).toEqual([])
    })

    it("doesn't start an agent the reserve would leave nothing, though minNodeUsd is left", async () => {
      const offered = stubs(11.8)
      const f = flow([start, spend("one"), agentNode("build")], [{ id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } }, { id: "one-build", from: { node: "one", port: "out" }, to: { node: "build", port: "in" } }], 13)

      expect(await engine.run(engine.start(f, {}))).toEqual({ status: "stopped", reason: "build not started: $1.20 left of the $13 run budget, all of it in the $1.30 reserve" })
      expect(offered).toEqual([])
    })

    it("starts a small run's agent when its budget covers minNodeUsd, though the reserve takes the offer below it", async () => {
      const offered = stubs(0)
      const f = flow([start, agentNode("build")], [{ id: "s-build", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }], 1)

      expect((await engine.run(engine.start(f, {}))).status).toBe("succeeded")
      expect(offered).toEqual([0.9])
    })

    it("offers the run's fallback what is left with the reserve given back", async () => {
      const offered = stubs(3, 0, true)
      const f = flow(
        [start, spend("one"), agentNode("fallback")],
        [{ id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } }, { id: "run-fb", from: { node: "run", port: "error" }, to: { node: "fallback", port: "in" } }],
        10,
      )
      await engine.run(engine.start(f, {}))

      expect(offered).toEqual([7])
    })

    it("starts an agent whose own budget fits in what is left, even below minNodeUsd", async () => {
      const offered = stubs(4.5)
      const f = flow([start, spend("one"), agentNode("build", { budgetUsd: 0.4 })], [{ id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } }, { id: "one-build", from: { node: "one", port: "out" }, to: { node: "build", port: "in" } }], 5, { reserveUsd: 0 })

      expect((await engine.run(engine.start(f, {}))).status).toBe("succeeded")
      expect(offered).toEqual([0.5])
    })

    it("offers a node what is left less a reserve of 10% of the budget", async () => {
      const offered = stubs(3)
      const f = flow([start, spend("one"), agentNode("build")], [{ id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } }, { id: "one-build", from: { node: "one", port: "out" }, to: { node: "build", port: "in" } }], 10)
      await engine.run(engine.start(f, {}))

      expect(offered).toEqual([6])
    })

    it("offers a node what is left less policy.reserveUsd", async () => {
      const offered = stubs(3)
      const f = flow([start, spend("one"), agentNode("build")], [{ id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } }, { id: "one-build", from: { node: "one", port: "out" }, to: { node: "build", port: "in" } }], 10, { reserveUsd: 0.5 })
      await engine.run(engine.start(f, {}))

      expect(offered).toEqual([6.5])
    })

    it("reports how far a run went over its budget", async () => {
      stubs(0, 3.5)
      const runId = engine.start(flow([start, agentNode("build")], [{ id: "s-build", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }], 2), {})
      await engine.run(runId)

      expect(log.read(runId).at(-1)).toMatchObject({ kind: "run.finished", status: "succeeded", overspentUsd: 1.5 })
    })

    it("reports no overrun on a run inside its budget", async () => {
      stubs(0, 1)
      const runId = engine.start(flow([start, agentNode("build")], [{ id: "s-build", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }], 2), {})
      await engine.run(runId)

      expect(log.read(runId).at(-1)).not.toHaveProperty("overspentUsd")
    })
  })

  describe("failure edges", () => {
    const trigger = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
    const boom = { id: "boom", type: "script", label: "Boom", cmd: node("console.error('nope');process.exit(2)"), ...at }
    // Writes its argument to a file, so a test can read what a template rendered to.
    const record = (id: string, text: string) => ({ id, type: "script", label: id, cmd: node(`require('fs').writeFileSync('${id}', process.argv[1])`).concat(text), ...at })
    const read = (file: string) => readFileSync(join(workspace, file), "utf8")

    it("sends a failed script to the run's error edge, not its own edges, passing on its reason and kind", async () => {
      const f = flow(
        [trigger, boom, record("tell", "{{nodes.boom.output.kind}}|{{nodes.boom.output.reason}}"), record("next", "x")],
        [
          { id: "s-b", from: { node: "start", port: "out" }, to: { node: "boom", port: "in" } },
          { id: "b-next", from: { node: "boom", port: "out" }, to: { node: "next", port: "in" } },
          { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" }, when: 'output.kind = "script"' },
        ],
      )
      const runId = engine.start(f, {})

      expect((await engine.run(runId)).status).toBe("failed")
      expect(path(runId)).toEqual(["start", "boom", "tell"])
      expect(read("tell")).toMatch(/^script\|exited 2: nope/)
      expect(log.read(runId).find(e => e.kind === "node.failed")).toMatchObject({ nodeId: "boom", cause: "script" })
    })

    it("skips the run's error edge when the node succeeds", async () => {
      const ok = { id: "ok", type: "script", label: "Ok", cmd: node("0"), ...at }
      const f = flow(
        [trigger, ok, record("next", "x"), record("tell", "x")],
        [{ id: "s-o", from: { node: "start", port: "out" }, to: { node: "ok", port: "in" } }, { id: "o-next", from: { node: "ok", port: "out" }, to: { node: "next", port: "in" } }, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }],
      )
      const runId = engine.start(f, {})

      expect((await engine.run(runId)).status).toBe("succeeded")
      expect(path(runId)).toEqual(["start", "ok", "next"])
    })

    it("gives a node with no executor its type's kind", async () => {
      engine = new Engine({ log, executors: { trigger: basicExecutors.trigger!, script: basicExecutors.script! }, workspaces: new SharedFolder(workspace) })
      const f = flow(
        [trigger, { id: "save", type: "store", label: "Save", adapter: "jira", op: "comment", ...at }, record("tell", "{{nodes.save.output.kind}}")],
        [{ id: "s-s", from: { node: "start", port: "out" }, to: { node: "save", port: "in" } }, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" }, when: 'output.kind = "adapter"' }],
      )

      expect((await engine.run(engine.start(f, {}))).status).toBe("failed")
      expect(read("tell")).toBe("adapter")
    })

    it("takes the run failure edge when a node fails with nothing to catch it", async () => {
      const f = flow(
        [trigger, boom, record("tell", "{{run.failure.kind}}|{{run.failure.reason}}")],
        [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "boom", port: "in" } }, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" }, when: 'output.kind = "script"' }],
      )
      const runId = engine.start(f, {})
      const outcome = await engine.run(runId)

      expect(outcome.status).toBe("failed")
      expect(outcome.reason).toMatch(/^boom: exited 2: nope/)
      expect(path(runId)).toEqual(["start", "boom", "tell"])
      expect(read("tell")).toMatch(/^script\|boom: exited 2: nope/)
    })

    it("takes the run failure edge for an uncaught agent failure, once", async () => {
      const agent = { run: async () => ({ kind: "failed" as const, reason: "ran out of turns", cause: "agent:error_max_turns" }) }
      engine = new Engine({ log, executors: { ...basicExecutors, agent }, workspaces: new SharedFolder(workspace) })
      const build = (id: string) => ({ id, type: "agent", label: id, prompt: "go", output: {}, ...at })
      const f = flow(
        [trigger, build("build"), build("fallback")],
        [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "run-fb", from: { node: "run", port: "error" }, to: { node: "fallback", port: "in" } }],
      )
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "failed", reason: "fallback: ran out of turns" })
      expect(path(runId)).toEqual(["start", "build", "fallback"])
      expect(log.read(runId).filter(e => e.kind === "run.failed-over")).toEqual([expect.objectContaining({ status: "failed", cause: "agent:error_max_turns" })])
    })

    it("fails the run when no run failure edge's condition holds", async () => {
      const f = flow(
        [trigger, boom, record("tell", "x")],
        [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "boom", port: "in" } }, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" }, when: 'output.kind = "run:budget"' }],
      )
      const runId = engine.start(f, {})

      expect((await engine.run(runId)).status).toBe("failed")
      expect(path(runId)).toEqual(["start", "boom"])
    })

    it("still fails the run when the node has no failure edge", async () => {
      const f = flow([trigger, boom, record("next", "x")], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "boom", port: "in" } }, { id: "b-next", from: { node: "boom", port: "out" }, to: { node: "next", port: "in" } }])
      const outcome = await engine.run(engine.start(f, {}))

      expect(outcome.status).toBe("failed")
      expect(outcome.reason).toMatch(/^boom: exited 2: nope/)
    })

    it("routes a failed agent on its SDK stop reason", async () => {
      const agent = { run: async () => ({ kind: "failed" as const, reason: "ran out of turns", cause: "agent:error_max_turns" }) }
      engine = new Engine({ log, executors: { ...basicExecutors, agent }, workspaces: new SharedFolder(workspace) })
      const f = flow(
        [trigger, { id: "build", type: "agent", label: "Build", prompt: "go", output: {}, ...at }, record("tell", "{{nodes.build.output.kind}}")],
        [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" }, when: 'output.kind = "agent:error_max_turns"' }],
      )
      const runId = engine.start(f, {})

      expect((await engine.run(runId)).status).toBe("failed")
      expect(read("tell")).toBe("agent:error_max_turns")
    })

    it("gives a thrown failure the node's kind", async () => {
      const store = { run: async () => { throw new Error("connection refused") } }
      engine = new Engine({ log, executors: { ...basicExecutors, store }, workspaces: new SharedFolder(workspace) })
      const f = flow(
        [trigger, { id: "save", type: "store", label: "Save", adapter: "jira", op: "comment", ...at }, record("tell", "{{nodes.save.output.kind}}")],
        [{ id: "s-s", from: { node: "start", port: "out" }, to: { node: "save", port: "in" } }, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }],
      )

      expect((await engine.run(engine.start(f, {}))).status).toBe("failed")
      expect(read("tell")).toBe("adapter")
    })

    it("takes the run failure edge once the run budget is spent", async () => {
      const costly = { run: async () => ({ kind: "finished" as const, output: null, costUsd: 3 }) }
      engine = new Engine({ log, executors: { ...basicExecutors, script: costly, gate: basicExecutors.gate! }, workspaces: new SharedFolder(workspace) })
      const f = flow(
        [trigger, { id: "one", type: "script", label: "One", cmd: node("0"), ...at }, { id: "two", type: "script", label: "Two", cmd: node("0"), ...at },
          { id: "tell", type: "gate", label: "Tell", cmd: node("require('fs').writeFileSync('tell', process.argv[1])").concat("{{run.failure.kind}}"), ...at }],
        [
          { id: "s-1", from: { node: "start", port: "out" }, to: { node: "one", port: "in" } },
          { id: "one-two", from: { node: "one", port: "out" }, to: { node: "two", port: "in" } },
          { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" }, when: 'output.kind = "run:budget"' },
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
      const f = Flow.parse({ ...loop, nodes: [...loop.nodes, record("tell", "{{run.failure.kind}}|{{run.failure.reason}}")], edges: [...loop.edges, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }] })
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
        edges: [...loop.edges, { id: "run-again", from: { node: "run", port: "error" }, to: { node: "again", port: "in" } }, { id: "again-self", from: { node: "again", port: "fail" }, to: { node: "again", port: "in" }, maxTraversals: 1 }],
      })
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "stuck", reason: "again-self reached its limit of 1" })
      expect(path(runId).filter(id => id === "again")).toHaveLength(2)
    })
  })
  describe("human nodes", () => {
    const trigger = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
    const ask = { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ship {{trigger.name}}?", timeoutMin: 30, ...at }
    const record = (id: string, text: string) => ({ id, type: "script", label: id, cmd: node(`require('fs').writeFileSync('${id}', process.argv[1])`).concat(text), ...at })
    const read = (file: string) => readFileSync(join(workspace, file), "utf8")
    const toAsk = { id: "s-a", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } }

    it("waits with its question, and an answer resumes the run with output { answer }", async () => {
      const f = flow([trigger, ask, record("next", "{{nodes.ask.output.answer}}")], [toAsk, { id: "a-n", from: { node: "ask", port: "answered" }, to: { node: "next", port: "in" } }])
      const runId = engine.start(f, { name: "v2" })
      const before = Date.now()

      expect((await engine.run(runId)).status).toBe("waiting")
      const [waiting] = engine.waiting(runId)
      expect(waiting).toMatchObject({ nodeId: "ask", question: "Ship v2?" })
      expect(log.read(runId).at(-1)).toMatchObject({ kind: "run.waiting", nodeIds: ["ask"] })
      expect(Date.parse(waiting!.until) - before).toBeGreaterThanOrEqual(30 * 60_000 - 1000)

      expect(await engine.answer(runId, "ask", "yes")).toEqual({ status: "succeeded", reason: undefined })
      expect(path(runId)).toEqual(["start", "ask", "next"])
      expect(read("next")).toBe("yes")
      expect(log.read(runId).find(e => e.kind === "node.answered")).toMatchObject({ nodeId: "ask", answer: "yes", channel: "ui", by: "someone" })
      expect(engine.waiting(runId)).toEqual([])
    })

    it("waits with its choices rendered, and the chosen one is the answer a later node reads", async () => {
      const choose = { ...ask, options: { kind: "choice", choices: ["ship {{trigger.name}}", "hold"] } }
      const f = flow([trigger, choose, record("next", "{{nodes.ask.output.answer}}")], [toAsk, { id: "a-n", from: { node: "ask", port: "answered" }, to: { node: "next", port: "in" } }])
      const runId = engine.start(f, { name: "v2" })
      await engine.run(runId)

      const options = { kind: "choice", choices: ["ship v2", "hold"] }
      expect(log.read(runId).find(e => e.kind === "node.waiting")).toMatchObject({ options })
      expect(engine.waiting(runId)[0]).toMatchObject({ options })
      expect((await engine.answer(runId, "ask", "hold")).status).toBe("succeeded")
      expect(read("next")).toBe("hold")
      expect(log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")).toMatchObject({ output: { answer: "hold", channel: "ui" } })
    })

    it("fails without asking when its choices all render empty", async () => {
      const choose = { ...ask, options: { kind: "choice", choices: ["{{trigger.none}}"] } }
      const runId = engine.start(flow([trigger, choose], [toAsk]), {})
      await engine.run(runId)

      expect(log.read(runId).find(e => e.kind === "node.failed")).toMatchObject({ nodeId: "ask", reason: "options: every choice rendered empty", cause: "human" })
    })

    it("outputs a form's answer as the object given", async () => {
      const form = { ...ask, options: { kind: "form", fields: [{ name: "env", label: "Env", choices: ["dev", "prod"] }, { name: "note", label: "Note" }] } }
      const f = flow([trigger, form, record("next", "{{nodes.ask.output.answer.env}}")], [toAsk, { id: "a-n", from: { node: "ask", port: "answered" }, to: { node: "next", port: "in" } }])
      const runId = engine.start(f, { name: "v2" })
      await engine.run(runId)

      await engine.answer(runId, "ask", { env: "prod", note: "x" })
      expect(log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")).toMatchObject({ output: { answer: { env: "prod", note: "x" } } })
      expect(read("next")).toBe("prod")
    })

    it("prefills a form field from a template, and records which fields the answer edited", async () => {
      const draft = { id: "draft", type: "script", label: "Draft", cmd: node("console.log('Fix login')"), ...at }
      const form = { ...ask, options: { kind: "form", fields: [{ name: "title", label: "Title", value: "{{nodes.draft.output.stdout}}" }] } }
      const f = flow([trigger, draft, form, record("next", "{{nodes.ask.output.edited}}")], [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "draft", port: "in" } }, { id: "d-a", from: { node: "draft", port: "out" }, to: { node: "ask", port: "in" } }, { id: "a-n", from: { node: "ask", port: "answered" }, to: { node: "next", port: "in" } }])
      const finished = (runId: string) => log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")

      const kept = engine.start(f, {})
      await engine.run(kept)
      const value = (engine.waiting(kept)[0]!.options as { fields: { value: string }[] }).fields[0]!.value
      expect(value).toContain("Fix login")
      await engine.answer(kept, "ask", { title: value })
      expect(finished(kept)).toMatchObject({ output: { answer: { title: value }, edited: [] } })
      expect(read("next")).toBe("[]")

      const changed = engine.start(f, {})
      await engine.run(changed)
      await engine.answer(changed, "ask", { title: "Fix sign-in" })
      expect(finished(changed)).toMatchObject({ output: { answer: { title: "Fix sign-in" }, edited: ["title"] } })
      expect(read("next")).toBe('["title"]')
    })

    it("rejects an answer to a node that isn't waiting", async () => {
      const f = flow([trigger, ask], [toAsk])
      const runId = engine.start(f, {})
      await engine.run(runId)

      await expect(engine.answer(runId, "start", "yes")).rejects.toThrow(/start is not waiting/)
      await engine.answer(runId, "ask", "yes")
      await expect(engine.answer(runId, "ask", "again")).rejects.toThrow(/ask is not waiting/)
    })

    it("takes its timeout edge when nobody answers", async () => {
      const f = flow(
        [trigger, ask, record("next", "x"), record("late", "{{nodes.ask.output.kind}}|{{nodes.ask.output.reason}}")],
        [toAsk, { id: "a-n", from: { node: "ask", port: "answered" }, to: { node: "next", port: "in" } }, { id: "a-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } }],
      )
      const runId = engine.start(f, {})
      await engine.run(runId)

      expect(await engine.timeout(runId, "ask")).toEqual({ status: "succeeded", reason: undefined })
      expect(path(runId)).toEqual(["start", "ask", "late"])
      expect(read("late")).toBe("timeout|no answer within 30 min")
      expect(log.read(runId).some(e => e.kind === "node.failed")).toBe(false)
    })

    it("ignores a timeout once the node has been answered", async () => {
      const f = flow([trigger, ask, record("late", "x")], [toAsk, { id: "a-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } }])
      const runId = engine.start(f, {})
      await engine.run(runId)
      await engine.answer(runId, "ask", "yes")

      expect(await engine.timeout(runId, "ask")).toBeUndefined()
      expect(path(runId)).toEqual(["start", "ask"])
    })

    it("fails with cause timeout when it has no timeout edge", async () => {
      const f = flow([trigger, ask, record("tell", "{{nodes.ask.output.kind}}")], [toAsk, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }])
      const runId = engine.start(f, {})
      await engine.run(runId)

      expect((await engine.timeout(runId, "ask"))?.status).toBe("failed")
      expect(read("tell")).toBe("timeout")
      expect(log.read(runId).find(e => e.kind === "node.failed")).toMatchObject({ nodeId: "ask", cause: "timeout" })
    })

    it("sends an uncaught timeout to the run failure edge", async () => {
      const f = flow([trigger, ask, record("tell", "{{run.failure.kind}}")], [toAsk, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" }, when: 'output.kind = "timeout"' }])
      const runId = engine.start(f, {})
      await engine.run(runId)

      expect(await engine.timeout(runId, "ask")).toEqual({ status: "failed", reason: "ask: no answer within 30 min" })
      expect(path(runId)).toEqual(["start", "ask", "tell"])
      expect(read("tell")).toBe("timeout")
    })

    it("fails the run on an uncaught timeout with no run failure edge", async () => {
      const runId = engine.start(flow([trigger, ask], [toAsk]), {})
      await engine.run(runId)

      expect(await engine.timeout(runId, "ask")).toEqual({ status: "failed", reason: "ask: no answer within 30 min" })
    })

    it("is stuck, naming the edge, when its timeout edges have reached their limit", async () => {
      const f = flow(
        [trigger, ask, record("tell", "{{run.failure.kind}}")],
        [toAsk, { id: "a-again", from: { node: "ask", port: "timeout" }, to: { node: "ask", port: "in" }, maxTraversals: 1 }, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }],
      )
      const runId = engine.start(f, {})
      await engine.run(runId)

      expect((await engine.timeout(runId, "ask"))?.status).toBe("waiting")
      expect(await engine.timeout(runId, "ask")).toEqual({ status: "stuck", reason: "ask: no answer within 30 min; a-again reached its limit of 1" })
      expect(path(runId)).toEqual(["start", "ask", "ask", "tell"])
      expect(read("tell")).toBe("run:max_traversals")
      expect(log.read(runId).find(e => e.kind === "run.failed-over")).toMatchObject({ status: "stuck", cause: "run:max_traversals" })
    })

    it("drops a waiting node once the run takes its failure edge", async () => {
      const boom = { id: "boom", type: "script", label: "Boom", cmd: node("console.error('nope');process.exit(2)"), ...at }
      const f = flow(
        [trigger, ask, boom, record("tell", "x")],
        [toAsk, { id: "s-b", from: { node: "start", port: "out" }, to: { node: "boom", port: "in" } }, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }],
      )
      const runId = engine.start(f, {})
      const outcome = await engine.run(runId)

      expect(outcome.status).toBe("failed")
      expect(outcome.reason).toMatch(/^boom: exited 2: nope/)
      expect(path(runId)).toEqual(["start", "ask", "boom", "tell"])
      expect(engine.waiting(runId)).toEqual([])
      await expect(engine.answer(runId, "ask", "yes")).rejects.toThrow(/ask is not waiting/)
      expect(await engine.timeout(runId, "ask")).toBeUndefined()
    })

    it("resumes from a fresh engine on the same log, as after a restart", async () => {
      const f = flow([trigger, ask, record("late", "x")], [toAsk, { id: "a-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } }])
      const runId = engine.start(f, {})
      await engine.run(runId)

      const restarted = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(workspace) })
      await expect(restarted.timeout(runId, "ask")).rejects.toThrow(/unknown run/)
      restarted.adopt(f, runId)

      expect(restarted.waiting(runId)).toHaveLength(1)
      expect((await restarted.timeout(runId, "ask"))?.status).toBe("succeeded")
      expect(path(runId)).toEqual(["start", "ask", "late"])
    })

    // A stored version that no longer parses (a node failure edge) reaches the engine as stored, without ports.
    it("takes an unparsed version's old timeout edge only on a timeout, and its node failure edge never on success", async () => {
      const ok = { id: "ok", type: "script", label: "Ok", cmd: node("0"), ...at }
      // Nodes as parsed, so they have their defaults; edges as stored in format 1, so they have no ports.
      const stored = {
        ...flow([trigger, ask, ok, record("next", "x"), record("late", "x"), record("tell", "x")], [toAsk]),
        format: undefined,
        edges: [
          toAsk,
          { id: "a-next", from: { node: "ask", port: "answered" }, to: { node: "next", port: "in" } },
          { id: "a-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } },
          { id: "s-o", from: { node: "start", port: "out" }, to: { node: "ok", port: "in" } },
          { id: "o-tell", from: { node: "ok", port: "out" }, to: { node: "tell", port: "in" }, on: "failure" },
        ],
      }
      expect(Flow.safeParse(stored).success).toBe(false)
      const f = stored as unknown as Flow
      const runId = engine.start(f, {})
      expect((await engine.run(runId)).status).toBe("waiting")

      expect(await engine.answer(runId, "ask", "yes")).toEqual({ status: "succeeded", reason: undefined })
      expect(path(runId).sort()).toEqual(["ask", "next", "ok", "start"])

      const timedOut = engine.start(f, {})
      await engine.run(timedOut)
      expect((await engine.timeout(timedOut, "ask"))?.status).toBe("succeeded")
      expect(path(timedOut).sort()).toEqual(["ask", "late", "ok", "start"])
    })

    it("refuses to start or adopt a Flow from a newer format than it knows", () => {
      const newer = { ...flow([trigger, ask], [toAsk]), format: FLOW_FORMAT + 1 }

      expect(() => engine.start(newer, {})).toThrow(/update fl0/)
      expect(() => engine.adopt(newer, "some-run")).toThrow(/update fl0/)
    })

    describe("on several channels", () => {
      let a: FakeChannel
      let b: FakeChannel
      const multi = { ...ask, channel: undefined, channels: [{ type: "a", room: "{{trigger.name}}-room" }, { type: "b" }] }

      beforeEach(() => {
        a = fakeChannel("a")
        b = fakeChannel("b")
        const channels = { ui: uiChannel, a, b }
        engine = new Engine({ log, executors: { ...basicExecutors, human: new HumanExecutor(channels) }, workspaces: new SharedFolder(workspace), channels })
      })

      const waitOn = async (f = flow([trigger, multi, record("next", "{{nodes.ask.output.answer}}")], [toAsk, { id: "a-n", from: { node: "ask", port: "answered" }, to: { node: "next", port: "in" } }])) => {
        const runId = engine.start(f, { name: "v2" })
        expect((await engine.run(runId)).status).toBe("waiting")

        return runId
      }

      it("asks on every channel with its config rendered, and records where", async () => {
        const runId = await waitOn()

        expect(a.asked).toEqual([{ runId, nodeId: "ask", question: "Ship v2?", config: { room: "v2-room" } }])
        expect(b.asked).toEqual([{ runId, nodeId: "ask", question: "Ship v2?", config: {} }])
        expect(log.read(runId).find(e => e.kind === "node.waiting")).toMatchObject({ asks: [{ channel: "a", ref: { channel: "a", n: 1 } }, { channel: "b", ref: { channel: "b", n: 1 } }] })
        expect(engine.waiting(runId)[0]).toMatchObject({ asks: [{ channel: "a" }, { channel: "b" }] })
      })

      it("passes each channel the rendered options, and closes the others with a form answer as JSON", async () => {
        const options = { kind: "form", fields: [{ name: "env", label: "Env for {{trigger.name}}" }] }
        const runId = await waitOn(flow([trigger, { ...multi, options }], [toAsk]))

        expect(a.asked[0]).toMatchObject({ options: { kind: "form", fields: [{ name: "env", label: "Env for v2" }] } })
        expect(b.asked[0]).toMatchObject({ options: { kind: "form", fields: [{ name: "env", label: "Env for v2" }] } })
        await engine.answer(runId, "ask", { env: "prod" }, undefined, { channel: "a", by: "sam" })
        await vi.waitFor(() => expect(b.closed).toEqual([{ ref: { channel: "b", n: 1 }, note: 'Answered on a by sam: {"env":"prod"}' }]))
      })

      it("resumes on the first answer with { answer, channel, by }, closes the other channel, and refuses a second answer", async () => {
        const runId = await waitOn()
        const outcomes: Promise<unknown>[] = []
        const stop = engine.listen(runId, "ask", o => outcomes.push(o))

        a.answer({ channel: "a", n: 1 }, "yes", "alex")
        expect(await outcomes[0]).toEqual({ status: "succeeded", reason: undefined })
        expect(read("next")).toBe("yes")
        expect(log.read(runId).find(e => e.kind === "node.answered")).toMatchObject({ answer: "yes", channel: "a", by: "alex" })
        expect(log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")).toMatchObject({ output: { answer: "yes", channel: "a", by: "alex" } })
        await vi.waitFor(() => expect(b.closed).toEqual([{ ref: { channel: "b", n: 1 }, note: "Answered on a by alex: yes" }]))
        expect(a.closed).toEqual([])

        const before = log.read(runId).length
        b.answer({ channel: "b", n: 1 }, "no", "sam")
        await expect(outcomes[1]).rejects.toBeInstanceOf(NotWaitingError)
        await expect(engine.answer(runId, "ask", "no")).rejects.toBeInstanceOf(NotWaitingError)
        expect(log.read(runId)).toHaveLength(before)
        stop()
      })

      it("closes every channel when nobody answers in time", async () => {
        const runId = await waitOn()

        await engine.timeout(runId, "ask")
        await vi.waitFor(() => expect(a.closed).toEqual([{ ref: { channel: "a", n: 1 }, note: "No answer in time" }]))
        expect(b.closed).toEqual([{ ref: { channel: "b", n: 1 }, note: "No answer in time" }])
      })

      it("finishes the node and goes on without waiting for a channel that never closes", async () => {
        b.hangCloses()
        const runId = await waitOn()

        expect(await engine.answer(runId, "ask", "yes", undefined, { channel: "a", by: "alex" })).toEqual({ status: "succeeded", reason: undefined })
        const kinds = log.read(runId).filter(e => "nodeId" in e && e.nodeId === "ask").map(e => e.kind)
        expect(kinds.slice(-2)).toEqual(["node.answered", "node.finished"])
        expect(b.closed).toHaveLength(1)
      })

      it("takes its timeout edges without waiting for a channel that never closes", async () => {
        a.hangCloses()
        const f = flow([trigger, multi, record("late", "x")], [toAsk, { id: "a-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } }])
        const runId = await waitOn(f)

        expect((await engine.timeout(runId, "ask"))?.status).toBe("succeeded")
        expect(read("late")).toBe("x")
      })

      it("records a channel that fails to close, and the run still succeeds", async () => {
        b.failCloses("gone")
        const runId = await waitOn()

        expect((await engine.answer(runId, "ask", "yes", undefined, { channel: "a", by: "alex" })).status).toBe("succeeded")
        await vi.waitFor(() => expect(log.read(runId).find(e => e.kind === "channel.failed")).toMatchObject({ nodeId: "ask", channel: "b", reason: "close: gone" }))
      })

      it("records a channel that fails to ask, and waits on the rest", async () => {
        a.failAsks("room not found")
        const runId = await waitOn()

        expect(log.read(runId).find(e => e.kind === "channel.failed")).toMatchObject({ nodeId: "ask", channel: "a", reason: "room not found" })
        expect(engine.waiting(runId)[0]).toMatchObject({ asks: [{ channel: "b" }] })
      })

      it("fails the node when every channel fails to ask", async () => {
        a.failAsks("room not found")
        b.failAsks("offline")
        const runId = engine.start(flow([trigger, multi], [toAsk]), { name: "v2" })

        expect(await engine.run(runId)).toEqual({ status: "failed", reason: "ask: every channel failed to ask: a: room not found; b: offline" })
      })

      it("counts a channel no adapter provides as a failed ask", async () => {
        const runId = await waitOn(flow([trigger, { ...multi, channels: [{ type: "b" }, { type: "telegram" }] }], [toAsk]))

        expect(log.read(runId).find(e => e.kind === "channel.failed")).toMatchObject({ channel: "telegram", reason: 'no channel "telegram"' })
      })
    })

    describe("rocketchat channel", () => {
      let rc: ReturnType<typeof fakeRocketChat>
      let b: FakeChannel
      const onRocketChat = { ...ask, channel: undefined, channels: [{ type: "rocketchat", room: "#fl0" }, { type: "b" }] }
      const answerFlow = flow([trigger, onRocketChat, record("next", "{{nodes.ask.output.answer}}")], [toAsk, { id: "a-n", from: { node: "ask", port: "answered" }, to: { node: "next", port: "in" } }])

      beforeEach(() => {
        rc = fakeRocketChat()
        rc.setName("alexId", "Alex")
        rc.setUsername("samId", "sam")
        b = fakeChannel("b")
        const rocketchat = createRocketChat({
          client: async () => new RocketChatClient({ url: rc.url, userId: rc.userId, token: rc.token }, rc.fetch, rc.socket),
          onError: () => {},
        })
        const channels = { ...channelRegistry({ rocketchat }), b }
        engine = new Engine({ log, executors: { ...basicExecutors, human: new HumanExecutor(channels) }, workspaces: new SharedFolder(workspace), channels })
      })

      const subscribed = () => rc.sockets.filter(s => s.open && s.subscribed).length
      // Waits on the question and listens, once the socket is subscribed so a reply from now on is seen.
      const waitOn = async (f = answerFlow, nodeId = "ask") => {
        const runId = engine.start(f, { name: "v2" })
        expect((await engine.run(runId)).status).toBe("waiting")
        const outcomes: Promise<unknown>[] = []
        const stop = engine.listen(runId, nodeId, o => outcomes.push(o))
        await vi.waitFor(() => expect(subscribed()).toBe(1))
        const question = engine.waiting(runId).find(w => w.nodeId === nodeId)!.asks.find(a => a.channel === "rocketchat")!.ref as { roomId: string; msgId: string }
        return { runId, outcomes, stop, question }
      }
      const thread = (msgId: string) => rc.messages.filter(m => m.tmid === msgId)

      it("resumes the run on a thread reply with { answer, channel: rocketchat, by }", async () => {
        const { runId, outcomes, stop, question } = await waitOn()
        expect(rc.messages.find(m => m._id === question.msgId)?.msg).toBe("Ship v2?\n\nReply in this thread to answer.")

        rc.replyInThread("alexId", question.msgId, "yes")
        await vi.waitFor(() => expect(outcomes).toHaveLength(1))
        expect(await outcomes[0]).toEqual({ status: "succeeded", reason: undefined })
        expect(read("next")).toBe("yes")
        expect(log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")).toMatchObject({ output: { answer: "yes", channel: "rocketchat", by: "Alex" } })
        await vi.waitFor(() => expect(b.closed).toEqual([{ ref: { channel: "b", n: 1 }, note: "Answered on rocketchat by Alex: yes" }]))
        stop()
      })

      it("resumes on a reply sent before it started listening, as after a restart", async () => {
        const runId = engine.start(answerFlow, { name: "v2" })
        expect((await engine.run(runId)).status).toBe("waiting")
        const question = engine.waiting(runId)[0]!.asks.find(a => a.channel === "rocketchat")!.ref as { msgId: string }
        rc.replyInThread("alexId", question.msgId, "yes")

        const outcomes: Promise<unknown>[] = []
        const stop = engine.listen(runId, "ask", o => outcomes.push(o))
        await vi.waitFor(() => expect(outcomes).toHaveLength(1))
        expect(await outcomes[0]).toEqual({ status: "succeeded", reason: undefined })
        expect(log.read(runId).find(e => e.kind === "node.answered")).toMatchObject({ answer: "yes", channel: "rocketchat", by: "Alex" })
        stop()
      })

      it("skips a reply outside the thread and fl0's own reply", async () => {
        const { runId, outcomes, stop, question } = await waitOn()

        rc.postAs("alexId", "no")
        rc.replyInThread(rc.bot._id, question.msgId, "fl0 here")
        rc.replyInThread("alexId", question.msgId, "yes")
        await vi.waitFor(() => expect(outcomes).toHaveLength(1))
        await outcomes[0]
        expect(log.read(runId).filter(e => e.kind === "node.answered")).toMatchObject([{ answer: "yes", channel: "rocketchat", by: "Alex" }])
        stop()
      })

      it("refuses a late thread reply after another channel answered, and closes the thread with how", async () => {
        const { runId, outcomes, stop, question } = await waitOn()

        b.answer({ channel: "b", n: 1 }, "no", "sam")
        expect(await outcomes[0]).toMatchObject({ status: "succeeded" })
        await vi.waitFor(() => expect(thread(question.msgId).map(m => m.msg)).toEqual(["Answered on b by sam: no"]))
        const before = log.read(runId).length

        rc.replyInThread("alexId", question.msgId, "yes")
        await vi.waitFor(() => expect(outcomes).toHaveLength(2))
        await expect(outcomes[1]).rejects.toBeInstanceOf(NotWaitingError)
        expect(log.read(runId)).toHaveLength(before)
        expect(read("next")).toBe("no")
        stop()
      })

      it("posts No answer in time in the thread when nobody answers", async () => {
        const { runId, stop, question } = await waitOn()

        await engine.timeout(runId, "ask")
        await vi.waitFor(() => expect(thread(question.msgId).map(m => m.msg)).toEqual(["No answer in time"]))
        expect(thread(question.msgId)[0]).toMatchObject({ u: { _id: rc.bot._id } })
        stop()
      })

      it("answers each of two waiting runs from its own thread", async () => {
        const one = await waitOn()
        const two = await waitOn()
        expect(one.question.msgId).not.toBe(two.question.msgId)

        rc.replyInThread("samId", two.question.msgId, "for two")
        rc.replyInThread("alexId", one.question.msgId, "for one")
        await vi.waitFor(() => expect(one.outcomes.length + two.outcomes.length).toBe(2))
        await Promise.all([...one.outcomes, ...two.outcomes])
        expect(log.read(one.runId).find(e => e.kind === "node.answered")).toMatchObject({ answer: "for one", channel: "rocketchat", by: "Alex" })
        expect(log.read(two.runId).find(e => e.kind === "node.answered")).toMatchObject({ answer: "for two", channel: "rocketchat", by: "sam" })
        one.stop()
        two.stop()
      })
    })
  })

  describe("ports", () => {
    const trigger = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
    const ok = (id: string) => ({ id, type: "script", label: id, cmd: node("0"), ...at })
    const decide = (expr: string) => ({ id: "d", type: "decision", label: "D", mode: "expr", expr, ...at })
    const gate = (code: number) => ({ id: "g", type: "gate", label: "G", cmd: node(`process.exit(${code})`), ...at })
    const finished = (runId: string, nodeId: string) => log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === nodeId)

    it.each([["true", "yes"], ['"abc"', "yes"], ["false", "no"], ["trigger.missing", "no"], ['""', "no"], ["0", "no"]])("takes a decision whose output is %s out of %s", async (expr, port) => {
      const f = flow(
        [trigger, decide(expr), ok("yes"), ok("no")],
        [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "d", port: "in" } }, { id: "d-yes", from: { node: "d", port: "yes" }, to: { node: "yes", port: "in" } }, { id: "d-no", from: { node: "d", port: "no" }, to: { node: "no", port: "in" } }],
      )
      const runId = engine.start(f, {})

      expect((await engine.run(runId)).status).toBe("succeeded")
      expect(path(runId)).toEqual(["start", "d", port])
      expect(finished(runId, "d")).toMatchObject({ port })
    })

    it.each([[0, "pass"], [1, "fail"], [3, "fail"]])("takes a gate that exits %i out of %s", async (code, port) => {
      const f = flow(
        [trigger, gate(code), ok("pass"), ok("fail")],
        [{ id: "s-g", from: { node: "start", port: "out" }, to: { node: "g", port: "in" } }, { id: "g-pass", from: { node: "g", port: "pass" }, to: { node: "pass", port: "in" } }, { id: "g-fail", from: { node: "g", port: "fail" }, to: { node: "fail", port: "in" } }],
      )
      const runId = engine.start(f, {})

      expect((await engine.run(runId)).status).toBe("succeeded")
      expect(path(runId)).toEqual(["start", "g", port])
      expect(finished(runId, "g")).toMatchObject({ port })
    })

    it("takes a human node's answered port on an answer, and its timeout port on a timeout", async () => {
      const ask = { id: "ask", type: "human", label: "Ask", channels: [{ type: "ui" }], question: "?", timeoutMin: 1, ...at }
      const f = flow(
        [trigger, ask, ok("next"), ok("late")],
        [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } }, { id: "a-next", from: { node: "ask", port: "answered" }, to: { node: "next", port: "in" } }, { id: "a-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } }],
      )
      const answered = engine.start(f, {})
      await engine.run(answered)
      expect((await engine.answer(answered, "ask", "go")).status).toBe("succeeded")
      expect(path(answered)).toEqual(["start", "ask", "next"])
      expect(finished(answered, "ask")).toMatchObject({ port: "answered" })

      const timedOut = engine.start(f, {})
      await engine.run(timedOut)
      expect((await engine.timeout(timedOut, "ask"))?.status).toBe("succeeded")
      expect(path(timedOut)).toEqual(["start", "ask", "late"])
      expect(log.read(timedOut).find(e => e.kind === "node.timed-out")).toMatchObject({ port: "timeout" })
    })

    it("puts out on node.finished for a node with one port", async () => {
      const f = flow([trigger, ok("work")], [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }])
      const runId = engine.start(f, {})
      await engine.run(runId)

      expect(finished(runId, "start")).toMatchObject({ port: "out" })
      expect(finished(runId, "work")).toMatchObject({ port: "out" })
    })

    it("never takes an edge on the port not chosen, even when its when holds", async () => {
      const f = flow(
        [trigger, decide("true"), ok("yes"), ok("no")],
        [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "d", port: "in" } }, { id: "d-yes", from: { node: "d", port: "yes" }, to: { node: "yes", port: "in" } }, { id: "d-no", from: { node: "d", port: "no" }, to: { node: "no", port: "in" }, when: "true" }],
      )
      const runId = engine.start(f, {})

      expect((await engine.run(runId)).status).toBe("succeeded")
      expect(path(runId)).toEqual(["start", "d", "yes"])
      expect(log.read(runId).some(e => e.kind === "edge.taken" && e.edgeId === "d-no")).toBe(false)
    })

    it("still applies when on the chosen port, and is stuck when none of its edges match", async () => {
      const f = flow(
        [trigger, decide("true"), ok("yes"), ok("no")],
        [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "d", port: "in" } }, { id: "d-yes", from: { node: "d", port: "yes" }, to: { node: "yes", port: "in" }, when: "false" }, { id: "d-no", from: { node: "d", port: "no" }, to: { node: "no", port: "in" } }],
      )
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "stuck", reason: "no edge out of d matched" })
      expect(path(runId)).toEqual(["start", "d"])
    })

    it("ends the branch, not the run, when the chosen port has no edges", async () => {
      const f = flow([trigger, decide("false"), ok("yes")], [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "d", port: "in" } }, { id: "d-yes", from: { node: "d", port: "yes" }, to: { node: "yes", port: "in" } }])
      const runId = engine.start(f, {})

      expect(await engine.run(runId)).toEqual({ status: "succeeded", reason: undefined })
      expect(path(runId)).toEqual(["start", "d"])
    })

    it("retries a failing node per its policy, then takes the run's error port", async () => {
      const shaky = { id: "shaky", type: "script", label: "Shaky", cmd: flaky(99), retry: { maxAttempts: 3, intervalSec: 0, on: ["script"] }, ...at }
      const quick = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(workspace), sleep: async () => {} })
      const f = flow(
        [trigger, shaky, ok("next"), ok("tell")],
        [{ id: "s-x", from: { node: "start", port: "out" }, to: { node: "shaky", port: "in" } }, { id: "x-next", from: { node: "shaky", port: "out" }, to: { node: "next", port: "in" } }, { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }],
      )
      const runId = quick.start(f, {})

      expect((await quick.run(runId)).status).toBe("failed")
      expect(path(runId)).toEqual(["start", "shaky", "shaky", "shaky", "tell"])
      expect(log.read(runId).filter(e => e.kind === "node.retrying")).toHaveLength(2)
      expect(log.read(runId).find(e => e.kind === "run.failed-over")).toMatchObject({ status: "failed", cause: "script" })
      expect(log.read(runId).some(e => e.kind === "edge.taken" && e.edgeId === "run-tell")).toBe(true)
    })

    it("fails the run when a failing node has no run edge to take", async () => {
      const f = flow([trigger, gate(0), { id: "boom", type: "script", label: "Boom", cmd: node("process.exit(1)"), ...at }, ok("next")], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "boom", port: "in" } }, { id: "b-next", from: { node: "boom", port: "out" }, to: { node: "next", port: "in" } }])
      const runId = engine.start(f, {})

      expect((await engine.run(runId)).status).toBe("failed")
      expect(path(runId)).toEqual(["start", "boom"])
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
          { id: "s-t", from: { node: "start", port: "out" }, to: { node: "think", port: "in" } },
          { id: "t-s", from: { node: "think", port: "out" }, to: { node: "say", port: "in" } },
        ],
      )

    it("records each entry a node logs as a node.log event between its start and finish", async () => {
      engine = new Engine({ log, executors: { ...basicExecutors, agent: talker }, workspaces: new SharedFolder(workspace) })
      const runId = engine.start(talkFlow(), {})

      expect((await engine.run(runId)).status).toBe("succeeded")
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

describe("channelRegistry", () => {
  it("offers the itsaplan adapter's channel alongside ui", () => {
    const fake = fakePlan()
    const registry = channelRegistry({ itsaplan: createItsaplan({ client: async () => fake.client }) })
    expect(Object.keys(registry).sort()).toEqual(["itsaplan", "ui"])
  })
})

describe("a run resumed by another engine", () => {
  const steps = [
    { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
    { id: "a", type: "script", label: "A", cmd: node("0"), ...at },
    { id: "b", type: "script", label: "B", cmd: node("0"), ...at },
    { id: "c", type: "script", label: "C", cmd: node("0"), ...at },
  ]
  const calls: string[] = []
  let log: MemoryEventLog
  let workspaces: SharedFolder
  // Called on b's first start, to stand in for the process dying or being told to stop there.
  let midB: () => void
  let died: boolean

  // Counts every script call; b's first call hangs until its signal aborts, as a killed child would.
  const script: Executor<"script"> = {
    run: async (n, _ctx, signal) => {
      calls.push(n.id)
      if (n.id === "b" && !died) {
        died = true
        midB()
        if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))

        return { kind: "failed", reason: "killed" }
      }

      return { kind: "finished", output: { exitCode: 0 } }
    },
  }
  const engineOn = () => new Engine({ log, executors: { ...basicExecutors, script }, workspaces })
  const started = (runId: string, nodeId: string) => log.read(runId).filter(e => e.kind === "node.started" && e.nodeId === nodeId).length

  beforeEach(() => {
    calls.length = 0
    died = false
    log = new MemoryEventLog()
    workspaces = new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-engine-")))
  })

  it("runs the interrupted node again and no other, when its engine died mid-node", async () => {
    const f = flow(steps, [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } }])
    const first = engineOn()
    const runId = first.start(f, {})
    // The dead engine's promise never settles; what it left in the log is all the next one has.
    const reached = new Promise<void>(resolve => (midB = resolve))
    void first.run(runId, new AbortController().signal)
    await reached
    expect(log.read(runId).at(-1)).toMatchObject({ kind: "node.started", nodeId: "b" })
    const opened = vi.spyOn(workspaces, "open")

    const second = engineOn()
    second.adopt(f, runId)

    expect(await second.run(runId)).toEqual({ status: "succeeded", reason: undefined })
    expect(calls).toEqual(["a", "b", "b", "c"])
    expect([started(runId, "start"), started(runId, "a"), started(runId, "b"), started(runId, "c")]).toEqual([1, 1, 2, 1])
    expect(opened).not.toHaveBeenCalled()
  })

  it("does not count an edge taken before the interruption twice", async () => {
    const f = flow(steps, [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" }, maxTraversals: 1 }, { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } }])
    const first = engineOn()
    const runId = first.start(f, {})
    const reached = new Promise<void>(resolve => (midB = resolve))
    void first.run(runId, new AbortController().signal)
    await reached

    const second = engineOn()
    second.adopt(f, runId)

    expect(await second.run(runId)).toMatchObject({ status: "succeeded" })
    expect(log.read(runId).filter(e => e.kind === "edge.taken" && e.edgeId === "a-b")).toHaveLength(1)
  })

  it("runs a node again that was waiting out a retry's backoff", async () => {
    const f = flow(
      [steps[0], { ...steps[1], retry: { on: ["script"], maxAttempts: 3, intervalSec: 60, backoffRate: 1, maxDelaySec: 60 } }],
      [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }],
    )
    let fail = true
    const failing: Executor<"script"> = { run: async n => (calls.push(n.id), fail ? { kind: "failed", reason: "flaky" } : { kind: "finished", output: { exitCode: 0 } }) }
    const backoff = new Promise<void>(resolve => (midB = resolve))
    // The first engine dies in its backoff: the sleep never returns.
    const first = new Engine({ log, executors: { ...basicExecutors, script: failing }, workspaces, sleep: () => (midB(), new Promise(() => {})) })
    const runId = first.start(f, {})
    void first.run(runId)
    await backoff
    expect(log.read(runId).at(-1)).toMatchObject({ kind: "node.retrying", nodeId: "a" })

    fail = false
    const second = new Engine({ log, executors: { ...basicExecutors, script: failing }, workspaces })
    second.adopt(f, runId)

    expect(await second.run(runId)).toMatchObject({ status: "succeeded" })
    expect(calls).toEqual(["a", "a"])
  })

  it("lets go of a run without finishing it, so the next engine goes on from the node it was in", async () => {
    const f = flow(steps, [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } }])
    const first = engineOn()
    const runId = first.start(f, {})
    const controller = new AbortController()
    midB = () => controller.abort(new LetGo("fl0 serve stopped"))
    const closed = vi.spyOn(workspaces, "close")

    expect(await first.run(runId, controller.signal)).toEqual({ status: "let-go", reason: "fl0 serve stopped" })
    expect(log.read(runId).at(-1)).toMatchObject({ kind: "node.started", nodeId: "b" })
    expect(closed).not.toHaveBeenCalled()

    const second = engineOn()
    second.adopt(f, runId)

    expect(await second.run(runId)).toMatchObject({ status: "succeeded" })
    expect(calls).toEqual(["a", "b", "b", "c"])
    expect(log.read(runId).filter(e => e.kind === "run.finished")).toHaveLength(1)
  })

  describe("when its engine died between a node's result and what follows it", () => {
    const ask = { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ship it?", timeoutMin: 30, ...at }
    const asking = () => flow([steps[0], ask, steps[2], steps[3]], [{ id: "s-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } }, { id: "ask-c", from: { node: "ask", port: "answered" }, to: { node: "c", port: "in" } }, { id: "ask-b", from: { node: "ask", port: "timeout" }, to: { node: "b", port: "in" } }])

    // The run's log as a kill just after its first event of that kind would leave it, and nothing called yet.
    const cutAfter = (runId: string, kind: string, nodeId: string) => {
      const events = log.read(runId)
      const cut = new MemoryEventLog()
      for (const e of events.slice(0, events.findIndex(e => e.kind === kind && "nodeId" in e && e.nodeId === nodeId) + 1)) cut.append(e)
      log = cut
      calls.length = 0
    }
    const resumed = (f: Flow, runId: string, executors = {}) => {
      const engine = new Engine({ log, executors: { ...basicExecutors, script, ...executors }, workspaces })
      engine.adopt(f, runId)

      return engine.run(runId)
    }

    beforeEach(() => {
      // b never hangs here: each run is played to its end first, then its log is cut.
      died = true
    })

    it("takes a finished node's edges, rather than calling the run done", async () => {
      const f = flow(steps, [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } }])
      const first = engineOn()
      const runId = first.start(f, {})
      await first.run(runId)
      cutAfter(runId, "node.finished", "a")
      expect(log.read(runId).at(-1)).toMatchObject({ kind: "node.finished", nodeId: "a" })

      expect(await resumed(f, runId)).toMatchObject({ status: "succeeded" })
      expect(calls).toEqual(["b", "c"])
      expect(log.read(runId).filter(e => e.kind === "edge.taken" && e.edgeId === "a-b")).toHaveLength(1)
    })

    it("leaves a finished node alone once its edges were taken", async () => {
      const f = flow(steps, [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } }])
      const first = engineOn()
      const runId = first.start(f, {})
      // Killed mid-b, a's edge long taken.
      died = false
      const reached = new Promise<void>(resolve => (midB = resolve))
      void first.run(runId)
      await reached

      expect(await resumed(f, runId)).toMatchObject({ status: "succeeded" })
      expect(log.read(runId).filter(e => e.kind === "edge.taken" && e.edgeId === "a-b")).toHaveLength(1)
    })

    it("fails the run for a node that had failed, rather than calling it succeeded", async () => {
      const f = flow(steps.slice(0, 2), [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }])
      const failing: Executor<"script"> = { run: async () => ({ kind: "failed", reason: "nope" }) }
      const first = new Engine({ log, executors: { ...basicExecutors, script: failing }, workspaces })
      const runId = first.start(f, {})
      await first.run(runId)
      cutAfter(runId, "node.failed", "a")

      expect(await resumed(f, runId, { script: failing })).toEqual({ status: "failed", reason: "a: nope" })
      expect(log.read(runId).filter(e => e.kind === "node.started" && e.nodeId === "a")).toHaveLength(1)
    })

    it("takes a timed-out node's timeout edges", async () => {
      const f = asking()
      const first = engineOn()
      const runId = first.start(f, {})
      await first.run(runId)
      await first.timeout(runId, "ask")
      cutAfter(runId, "node.timed-out", "ask")

      expect(await resumed(f, runId)).toMatchObject({ status: "succeeded" })
      expect(calls).toEqual(["b"])
    })

    it("finishes an answered node and goes on from it", async () => {
      const f = asking()
      const first = engineOn()
      const runId = first.start(f, {})
      await first.run(runId)
      await first.answer(runId, "ask", "yes", undefined, { channel: "ui", by: "alice" })
      cutAfter(runId, "node.answered", "ask")

      expect(await resumed(f, runId)).toMatchObject({ status: "succeeded" })
      expect(calls).toEqual(["c"])
      expect(log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")).toMatchObject({ output: { answer: "yes", channel: "ui", by: "alice" } })
    })
  })
})
