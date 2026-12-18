import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "../engine.ts"
import { MemoryEventLog, type Stamped } from "../events.ts"
import { SharedFolder } from "../workspaces.ts"
import { basicExecutors } from "./basic.ts"
import { SubflowExecutor } from "./subflow.ts"

const at = { x: 0, y: 0 }
const start = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }

function flow(id: string, nodes: unknown[], edges: unknown[]) {
  return Flow.parse({ id, name: id, version: 1, policy: { budgetUsd: 5 }, nodes: [start, ...nodes], edges })
}

// Doubles the number it is triggered with.
const double = flow("double", [{ id: "twice", type: "decision", label: "Twice", mode: "expr", expr: "trigger.n * 2", ...at }], [{ id: "s-t", from: "start", to: "twice" }])
const refuse = flow("refuse", [{ id: "no", type: "end", label: "No", outcome: "failed", reason: "not {{trigger.n}}", ...at }], [{ id: "s-n", from: "start", to: "no" }])
const ask = flow("ask", [{ id: "who", type: "human", label: "Who", channels: [{ type: "ui" }], question: "?", timeoutMin: 1, ...at }], [{ id: "s-w", from: "start", to: "who" }])

function parent(sub: Record<string, unknown>, id = "parent", more: { nodes?: unknown[]; edges?: unknown[] } = {}) {
  return flow(
    id,
    [{ id: "sub", type: "subflow", label: "Sub", ...at, ...sub }, { id: "done", type: "end", label: "Done", ...at }, ...(more.nodes ?? [])],
    [{ id: "s-sub", from: "start", to: "sub" }, { id: "sub-done", from: "sub", to: "done" }, ...(more.edges ?? [])],
  )
}

describe("SubflowExecutor", () => {
  let log: MemoryEventLog
  let engine: Engine
  let flows: Record<string, Flow>
  let all: Stamped[]

  beforeEach(() => {
    log = new MemoryEventLog()
    flows = { double, refuse, ask }
    all = []
    const append = log.append.bind(log)
    // The log reads by run, so the test keeps every Event to find the child Runs.
    log.append = event => {
      const stamped = append(event)
      all.push(stamped)

      return stamped
    }
    const subflow = new SubflowExecutor({ flows: id => flows[id], engine: () => engine, log })
    engine = new Engine({ log, executors: { ...basicExecutors, subflow }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-subflow-"))) })
  })

  const run = async (f: Flow, trigger: unknown) => {
    flows[f.id] = f
    const runId = engine.start(f, trigger)

    return { runId, outcome: await engine.run(runId) }
  }
  const started = () => all.flatMap(e => (e.kind === "run.started" ? [e] : []))
  const of = <K extends Stamped["kind"]>(runId: string, kind: K) => log.read(runId).filter((e): e is Extract<Stamped, { kind: K }> => e.kind === kind)
  const failure = (runId: string) => of(runId, "node.failed").find(e => e.nodeId === "sub")

  it("starts a child Run with its rendered input as trigger, and outputs the child's result", async () => {
    const { runId, outcome } = await run(parent({ flow: "double", input: { n: "{{trigger.count}}", note: "from {{run.id}}" } }), { count: 4 })

    expect(outcome.status).toBe("succeeded")
    const [, child] = started()
    expect(child).toMatchObject({ flowId: "double", parent: { runId, nodeId: "sub" }, trigger: { n: 4, note: `from ${runId}` } })
    expect(started()).toHaveLength(2)
    expect(of(child!.runId, "run.finished")[0]?.status).toBe("succeeded")
    expect(of(runId, "node.finished").find(e => e.nodeId === "sub")?.output).toEqual({
      runId: child!.runId,
      status: "succeeded",
      output: { start: { n: 4, note: `from ${runId}` }, twice: 8 },
    })
  })

  it("gives the child the parent's trigger when it has no input", async () => {
    await run(parent({ flow: "double" }), { n: 3 })

    expect(started()[1]?.trigger).toEqual({ n: 3 })
  })

  it("with each, starts one child Run per item in order and outputs their results", async () => {
    const { runId, outcome } = await run(parent({ flow: "double", each: "trigger.numbers", input: { n: "{{item}}", at: "{{index}}" } }), { numbers: [1, 2, 3] })

    expect(outcome.status).toBe("succeeded")
    const children = started().slice(1)
    expect(children.map(c => c.trigger)).toEqual([{ n: 1, at: 0 }, { n: 2, at: 1 }, { n: 3, at: 2 }])
    expect(children.every(c => c.parent?.runId === runId && c.parent.nodeId === "sub")).toBe(true)
    expect(of(runId, "node.finished").find(e => e.nodeId === "sub")?.output).toEqual(
      children.map((c, i) => ({ runId: c.runId, status: "succeeded", output: { start: { n: i + 1, at: i }, twice: (i + 1) * 2 } })),
    )
  })

  it("with each and no input, triggers each child with its item", async () => {
    await run(parent({ flow: "double", each: "trigger.items" }), { items: [{ n: 5 }, { n: 6 }] })

    expect(started().slice(1).map(c => c.trigger)).toEqual([{ n: 5 }, { n: 6 }])
  })

  it("finishes with an empty list and no child Run when each has no items", async () => {
    const { runId, outcome } = await run(parent({ flow: "double", each: "trigger.numbers" }), { numbers: [] })

    expect(outcome.status).toBe("succeeded")
    expect(started()).toHaveLength(1)
    expect(of(runId, "node.finished").find(e => e.nodeId === "sub")?.output).toEqual([])
  })

  it("adds up what its child Runs cost", async () => {
    const spend = flow("spend", [{ id: "pay", type: "script", label: "Pay", cmd: ["true"], ...at }], [{ id: "s-p", from: "start", to: "pay" }])
    flows.spend = spend
    const subflow = new SubflowExecutor({ flows: id => flows[id], engine: () => engine, log })
    engine = new Engine({ log, executors: { ...basicExecutors, subflow, script: { run: async () => ({ kind: "finished", output: null, costUsd: 0.25 }) } }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-subflow-"))) })

    const { runId } = await run(parent({ flow: "spend", each: "trigger.items" }), { items: [1, 2] })

    expect(of(runId, "node.finished").find(e => e.nodeId === "sub")?.costUsd).toBe(0.5)
  })

  it("fails with cause subflow when no Flow has the id", async () => {
    const { runId, outcome } = await run(parent({ flow: "missing" }), {})

    expect(outcome.status).toBe("failed")
    expect(failure(runId)).toMatchObject({ cause: "subflow", reason: 'no Flow "missing"' })
    expect(started()).toHaveLength(1)
  })

  it("fails with cause subflow when each is not a list", async () => {
    const { runId } = await run(parent({ flow: "double", each: "trigger.numbers" }), { numbers: "three" })

    expect(failure(runId)).toMatchObject({ cause: "subflow", reason: "each (trigger.numbers) is not a list" })
    expect(started()).toHaveLength(1)
  })

  it("fails when its child Run fails, stops at that item, and the parent takes its error Edge", async () => {
    const caught = { nodes: [{ id: "tell", type: "end", label: "Tell", ...at }], edges: [{ id: "run-tell", from: "run", to: "tell", port: "error" }] }
    const { runId, outcome } = await run(parent({ flow: "refuse", each: "trigger.numbers", input: { n: "{{item}}" } }, "parent", caught), { numbers: [1, 2] })

    const children = started().slice(1)
    expect(children).toHaveLength(1)
    expect(failure(runId)).toMatchObject({ cause: "subflow", reason: `child run ${children[0]!.runId} of "refuse" failed: not 1` })
    expect(of(runId, "run.failed-over")[0]).toMatchObject({ cause: "subflow" })
    expect(of(runId, "node.started").map(e => e.nodeId)).toContain("tell")
    expect(outcome.status).toBe("failed")
  })

  it("fails when its child Run waits on a person, and stops that child", async () => {
    const { runId } = await run(parent({ flow: "ask" }), {})

    const child = started()[1]!
    expect(failure(runId)).toMatchObject({ cause: "subflow", reason: expect.stringContaining(`child run ${child.runId} of "ask" is waiting`) })
    expect(of(child.runId, "run.finished")[0]?.status).toBe("stopped")
  })

  it("fails a Flow that names itself, starting no child Run", async () => {
    const { runId } = await run(parent({ flow: "loop" }, "loop"), {})

    expect(failure(runId)).toMatchObject({ cause: "subflow", reason: 'Flow "loop" would run inside itself' })
    expect(started()).toHaveLength(1)
  })

  it("fails a Flow that reaches itself through another, however deep", async () => {
    flows.inner = parent({ flow: "outer" }, "inner")
    const { runId } = await run(parent({ flow: "inner" }, "outer"), {})

    expect(started().map(s => s.flowId)).toEqual(["outer", "inner"])
    expect(failure(started()[1]!.runId)).toMatchObject({ cause: "subflow", reason: 'Flow "outer" would run inside itself' })
    expect(failure(runId)?.cause).toBe("subflow")
  })
})
