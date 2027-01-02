import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine, LetGo } from "../engine.ts"
import { MemoryEventLog, type Stamped } from "../events.ts"
import { SharedFolder } from "../workspaces.ts"
import { basicExecutors } from "./basic.ts"
import { SubflowExecutor } from "./subflow.ts"

const at = { x: 0, y: 0 }
const start = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }

function flow(id: string, nodes: unknown[], edges: unknown[], policy: Record<string, unknown> = { budgetUsd: 5 }) {
  return Flow.parse({ id, name: id, version: 1, policy, nodes: [start, ...nodes], edges })
}

// Doubles the number it is triggered with.
const double = flow("double", [{ id: "twice", type: "decision", label: "Twice", mode: "expr", expr: "trigger.n * 2", ...at }], [{ id: "s-t", from: { node: "start", port: "out" }, to: { node: "twice", port: "in" } }])
const refuse = flow("refuse", [{ id: "no", type: "end", label: "No", outcome: "failed", reason: "not {{trigger.n}}", ...at }], [{ id: "s-n", from: { node: "start", port: "out" }, to: { node: "no", port: "in" } }])
const ask = flow("ask", [{ id: "who", type: "human", label: "Who", channels: [{ type: "ui" }], question: "?", timeoutMin: 1, ...at }], [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "who", port: "in" } }])

function parent(sub: Record<string, unknown>, id = "parent", more: { nodes?: unknown[]; edges?: unknown[]; policy?: Record<string, unknown> } = {}) {
  return flow(
    id,
    [{ id: "sub", type: "subflow", label: "Sub", ...at, ...sub }, { id: "done", type: "end", label: "Done", ...at }, ...(more.nodes ?? [])],
    [{ id: "s-sub", from: { node: "start", port: "out" }, to: { node: "sub", port: "in" } }, { id: "sub-done", from: { node: "sub", port: "out" }, to: { node: "done", port: "in" } }, ...(more.edges ?? [])],
    more.policy,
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

  it("logs its one child Run on the node while it runs and when it ends, for a Flow with no kind and no each, so the parent can show it", async () => {
    const { runId } = await run(parent({ flow: "double", input: { n: "{{trigger.count}}" } }), { count: 4 })
    const [, child] = started()
    const logged = of(runId, "node.log").filter(e => e.nodeId === "sub").map(e => e.entry)
    expect(logged).toEqual([
      expect.objectContaining({ kind: "child", index: 0, total: 1, runId: child!.runId, status: "running" }),
      expect.objectContaining({ kind: "child", index: 0, total: 1, runId: child!.runId, status: "succeeded" }),
    ])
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
    const spend = flow("spend", [{ id: "pay", type: "script", label: "Pay", cmd: ["true"], ...at }], [{ id: "s-p", from: { node: "start", port: "out" }, to: { node: "pay", port: "in" } }])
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
    const caught = { nodes: [{ id: "tell", type: "end", label: "Tell", ...at }], edges: [{ id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }] }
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
  describe("with concurrency and toleratedFailures", () => {
    // Fails when its item is in trigger.bad; otherwise doubles it.
    const maybe = flow("maybe", [
      { id: "check", type: "decision", label: "Check", mode: "expr", expr: "trigger.n in trigger.bad", ...at },
      { id: "no", type: "end", label: "No", outcome: "failed", reason: "bad {{trigger.n}}", ...at },
      { id: "twice", type: "decision", label: "Twice", mode: "expr", expr: "trigger.n * 2", ...at },
    ], [
      { id: "s-c", from: { node: "start", port: "out" }, to: { node: "check", port: "in" } },
      { id: "c-n", from: { node: "check", port: "yes" }, to: { node: "no", port: "in" } },
      { id: "c-t", from: { node: "check", port: "no" }, to: { node: "twice", port: "in" } },
    ])
    let going: number
    let most: number
    // Called as each child's run ends; and the item n whose child's run throws, as an engine that breaks would.
    let afterChild: (() => void) | undefined
    let throwFor: number | undefined

    beforeEach(() => {
      flows.maybe = maybe
      going = 0
      most = 0
      afterChild = undefined
      throwFor = undefined
      // Each child takes a few ticks, so children started side by side overlap.
      const engineOf = () => ({
        start: engine.start.bind(engine), stop: engine.stop.bind(engine), adopt: engine.adopt.bind(engine), knows: engine.knows.bind(engine),
        run: async (runId: string, signal?: AbortSignal) => {
          most = Math.max(most, ++going)
          try {
            for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1))
            if ((of(runId, "run.started")[0]?.trigger as { n?: number } | undefined)?.n === throwFor) throw new Error("engine broke")
            return await engine.run(runId, signal)
          } finally {
            going--
            afterChild?.()
          }
        },
      })
      const subflow = new SubflowExecutor({ flows: id => flows[id], engine: engineOf, log })
      engine = new Engine({ log, executors: { ...basicExecutors, subflow }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-subflow-"))) })
    })

    const items = (bad: number[], n = 4) => ({ items: Array.from({ length: n }, (_, i) => ({ n: i, bad })) })
    const each = { flow: "maybe", each: "trigger.items", concurrency: 2 }

    it("goes on past a tolerated failure, two at a time, and outputs each item's status in order", async () => {
      const { runId, outcome } = await run(parent({ ...each, toleratedFailures: 1 }), items([1]))

      expect(outcome.status).toBe("succeeded")
      const children = started().slice(1)
      expect(children).toHaveLength(4)
      const output = of(runId, "node.finished").find(e => e.nodeId === "sub")?.output as { items: Record<string, unknown>[]; failed: number; succeeded: number }
      expect(output.failed).toBe(1)
      expect(output.succeeded).toBe(3)
      const byIndex = (i: number) => children.find(c => c.parent?.index === i)!.runId
      expect(output.items).toEqual([
        { status: "succeeded", runId: byIndex(0), output: expect.objectContaining({ twice: 0 }) },
        { status: "failed", runId: byIndex(1), failure: `child run ${byIndex(1)} of "maybe" failed: bad 1` },
        { status: "succeeded", runId: byIndex(2), output: expect.objectContaining({ twice: 4 }) },
        { status: "succeeded", runId: byIndex(3), output: expect.objectContaining({ twice: 6 }) },
      ])
      expect(most).toBe(2)
      // Each child's end is logged on the node, for the canvas's count and links.
      const ends = of(runId, "node.log").flatMap(e => (e.entry.kind === "child" && e.entry.status !== "running" ? [e.entry] : []))
      expect(ends.map(e => [e.index, e.status]).sort()).toEqual([[0, "succeeded"], [1, "failed"], [2, "succeeded"], [3, "succeeded"]])
      expect(ends.every(e => e.total === 4)).toBe(true)
    })

    it("fails with cause subflow once more fail than it tolerates, starting no more", async () => {
      const { runId, outcome } = await run(parent({ ...each, toleratedFailures: 1 }), items([1, 2], 6))

      expect(outcome.status).toBe("failed")
      expect(failure(runId)).toMatchObject({ cause: "subflow", reason: expect.stringContaining("2 of 6 child runs failed") })
      const indices = started().slice(1).map(c => c.parent?.index)
      expect(indices).not.toContain(4)
      expect(indices).not.toContain(5)
      // Every child that started has finished: none is left going.
      for (const c of started().slice(1)) expect(of(c.runId, "run.finished")).toHaveLength(1)
    })

    it("starts no more children once its parent Run is let go, though the child going succeeds", async () => {
      const f = parent({ ...each, concurrency: 1 })
      flows[f.id] = f
      const runId = engine.start(f, items([]))
      const letGo = new AbortController()
      afterChild = () => letGo.abort(new LetGo("restarting"))
      const outcome = await engine.run(runId, letGo.signal)

      expect(outcome.status).toBe("let-go")
      expect(started().slice(1)).toHaveLength(1)
    })

    it("stops a child an earlier engine left going when the list is already over its failures", async () => {
      const slow = flow("slow", [{ id: "work", type: "script", label: "Work", cmd: ["true"], ...at }], [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }])
      const letGo = new AbortController()
      // Item 1 fails once item 0 is going; item 0 works until it is let go.
      const script = {
        run: async (_node: unknown, ctx: { data: { trigger: unknown } }, signal: AbortSignal) => {
          if ((ctx.data.trigger as { n: number }).n === 1) {
            await new Promise(r => setTimeout(r, 20))

            return { kind: "failed" as const, cause: "exit" as const, reason: "bad" }
          }
          await new Promise<void>(r => signal.addEventListener("abort", () => r(), { once: true }))

          return { kind: "finished" as const, output: null, costUsd: 0 }
        },
      }
      const restart = () => {
        const subflow = new SubflowExecutor({ flows: id => flows[id], engine: () => engine, log })
        engine = new Engine({ log, executors: { ...basicExecutors, subflow, script }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-subflow-"))) })
      }
      // The restart lands just as item 1's failure is recorded, before its node can stop item 0.
      const append = log.append.bind(log)
      log.append = event => {
        const stamped = append(event)
        if (event.kind === "run.finished" && event.status === "failed") letGo.abort(new LetGo("restarting"))

        return stamped
      }
      const f = parent({ flow: "slow", each: "trigger.items", concurrency: 2, toleratedFailures: 0 })
      Object.assign(flows, { slow, [f.id]: f })

      restart()
      const runId = engine.start(f, { items: [{ n: 0 }, { n: 1 }] })
      expect((await engine.run(runId, letGo.signal)).status).toBe("let-go")
      const [first, second] = started().slice(1).map(c => c.runId)
      expect(of(first!, "run.finished")).toHaveLength(0)

      restart()
      engine.adopt(f, runId)
      expect((await engine.run(runId)).status).toBe("failed")

      expect(of(first!, "run.finished").map(e => e.status)).toEqual(["stopped"])
      expect(of(second!, "run.finished").map(e => e.status)).toEqual(["failed"])
      expect(failure(runId)).toMatchObject({ cause: "subflow", reason: expect.stringContaining("1 of 2 child runs failed") })
      expect(of(runId, "node.log").at(-1)?.entry).toMatchObject({ kind: "child", index: 0, status: "stopped" })
    })

    it("fails with cause subflow when a child's run throws, and leaves no other child going", async () => {
      throwFor = 1
      const { runId, outcome } = await run(parent({ ...each, toleratedFailures: 3 }), items([], 6))

      expect(outcome.status).toBe("failed")
      expect(failure(runId)).toMatchObject({ cause: "subflow", reason: expect.stringContaining("engine broke") })
      const children = started().slice(1)
      expect(children.length).toBeLessThan(6)
      for (const c of children.filter(c => c.trigger && (c.trigger as { n: number }).n !== 1)) expect(of(c.runId, "run.finished")).toHaveLength(1)
    })

    it("refuses to run children side by side in their parent's workspace", async () => {
      flows.maybe = Flow.parse({ ...maybe, workspace: { type: "inherit" } })
      const { runId } = await run(parent(each), items([]))

      expect(failure(runId)).toMatchObject({ cause: "subflow", reason: `"maybe" works in its parent's workspace, so its child Runs can't go side by side` })
      expect(started()).toHaveLength(1)
    })

    it("tolerates a percentage of the items", async () => {
      const ok = await run(parent({ ...each, toleratedFailures: "25%" }), items([1]))
      expect(ok.outcome.status).toBe("succeeded")

      const bad = await run(parent({ ...each, toleratedFailures: "25%" }, "parent2"), items([1, 2], 6))
      expect(failure(bad.runId)?.cause).toBe("subflow")
    })

    it("without toleratedFailures, stops at the first failure and outputs a plain list when all succeed", async () => {
      const { runId } = await run(parent(each), items([]))
      const output = of(runId, "node.finished").find(e => e.nodeId === "sub")?.output
      expect(Array.isArray(output) && output.map(r => (r as { status: string }).status)).toEqual(["succeeded", "succeeded", "succeeded", "succeeded"])
      expect(most).toBe(2)

      const failing = await run(parent(each, "parent2"), items([0], 6))
      expect(failure(failing.runId)?.cause).toBe("subflow")
      expect(started().filter(s => s.parent?.runId === failing.runId).length).toBeLessThan(6)
    })
  })

  describe("agents in child Runs going side by side", () => {
    const think = flow("think", [{ id: "ask", type: "agent", label: "Ask", prompt: "hi", output: {}, ...at }], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } }])
    let going: number
    let most: number

    beforeEach(() => {
      flows.think = think
      going = 0
      most = 0
      // Each agent takes a few ticks, so agents in children started side by side would overlap.
      const agent = {
        run: async () => {
          most = Math.max(most, ++going)
          for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 1))
          going--
          return { kind: "finished" as const, output: null, costUsd: 0 }
        },
      }
      const subflow = new SubflowExecutor({ flows: id => flows[id], engine: () => engine, log })
      engine = new Engine({ log, executors: { ...basicExecutors, subflow, agent }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-subflow-"))) })
    })

    it("count against the parent Run's maxAgents", async () => {
      const { outcome } = await run(parent({ flow: "think", each: "trigger.items", concurrency: 3 }, "parent", { policy: { budgetUsd: 5, maxAgents: 1 } }), { items: [1, 2, 3] })

      expect(outcome.status).toBe("succeeded")
      expect(started().slice(1)).toHaveLength(3)
      expect(most).toBe(1)
    })

    it("go side by side up to the parent's maxAgents", async () => {
      await run(parent({ flow: "think", each: "trigger.items", concurrency: 3 }, "parent", { policy: { budgetUsd: 5, maxAgents: 2 } }), { items: [1, 2, 3] })

      expect(most).toBe(2)
    })
  })

  describe("money held by a child still going", () => {
    // One paid step, costing what its trigger says; a slow one takes a few ticks.
    const pay = flow("pay", [{ id: "pay", type: "script", label: "Pay", cmd: ["true"], ...at }], [{ id: "s-p", from: { node: "start", port: "out" }, to: { node: "pay", port: "in" } }])

    beforeEach(() => {
      flows.pay = pay
      const script = {
        run: async (_node: unknown, ctx: { data: { trigger: unknown } }) => {
          const { cost, slow } = ctx.data.trigger as { cost: number; slow?: boolean }
          if (slow) for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 1))
          return { kind: "finished" as const, output: null, costUsd: cost }
        },
      }
      const subflow = new SubflowExecutor({ flows: id => flows[id], engine: () => engine, log })
      engine = new Engine({ log, executors: { ...basicExecutors, subflow, script }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-subflow-"))) })
    })

    it("is waited for before the node says its children have spent what it had left", async () => {
      const items = [{ cost: 0.5 }, { cost: 0.05, slow: true }, { cost: 0.05 }]
      const { runId, outcome } = await run(parent({ flow: "pay", each: "trigger.items", concurrency: 2 }, "parent", { policy: { budgetUsd: 1, reserveUsd: 0 } }), { items })

      expect(failure(runId)).toBeUndefined()
      expect(outcome.status).toBe("succeeded")
      expect(started().slice(1)).toHaveLength(3)
    })
  })

  describe("within the parent's budget", () => {
    // Two paid steps in a row, each costing $0.25.
    const spend = flow("spend", [{ id: "pay", type: "script", label: "Pay", cmd: ["true"], ...at }, { id: "more", type: "script", label: "More", cmd: ["true"], ...at }], [{ id: "s-p", from: { node: "start", port: "out" }, to: { node: "pay", port: "in" } }, { id: "p-m", from: { node: "pay", port: "out" }, to: { node: "more", port: "in" } }])

    beforeEach(() => {
      flows.spend = spend
      const subflow = new SubflowExecutor({ flows: id => flows[id], engine: () => engine, log })
      engine = new Engine({ log, executors: { ...basicExecutors, subflow, script: { run: async () => ({ kind: "finished", output: null, costUsd: 0.25 }) } }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-subflow-"))) })
    })

    it("starts no more child Runs once they have spent what the parent has left", async () => {
      const { runId, outcome } = await run(parent({ flow: "spend", each: "trigger.items" }, "parent", { policy: { budgetUsd: 1, reserveUsd: 0 } }), { items: [1, 2, 3] })

      expect(started().slice(1)).toHaveLength(2)
      expect(failure(runId)).toMatchObject({ cause: "run:budget", reason: "child run 3 of 3 not started: its child Runs have spent the $1.00 this node had left of the run budget", costUsd: 1 })
      expect(outcome.status).toBe("failed")
    })

    it("splits what the parent has left between child Runs going side by side, so together they spend no more", async () => {
      const { runId } = await run(parent({ flow: "spend", each: "trigger.items", concurrency: 2, toleratedFailures: 2 }, "parent", { policy: { budgetUsd: 0.5, reserveUsd: 0 } }), { items: [1, 2] })

      const children = started().slice(1)
      expect(children).toHaveLength(2)
      const spent = children.flatMap(c => of(c.runId, "node.finished")).reduce((sum, e) => sum + e.costUsd, 0)
      expect(spent).toBeLessThanOrEqual(0.5)
      expect(of(runId, "node.finished").find(e => e.nodeId === "sub")?.costUsd ?? failure(runId)?.costUsd).toBeLessThanOrEqual(0.5)
    })

    it("gives a child Run no more budget than the parent has left", async () => {
      const { runId } = await run(parent({ flow: "spend" }, "parent", { policy: { budgetUsd: 0.25, reserveUsd: 0 } }), {})

      const child = started()[1]!
      expect(of(child.runId, "node.started").map(e => e.nodeId)).toEqual(["start", "pay"])
      expect(of(child.runId, "run.finished")[0]).toMatchObject({ status: "stopped", reason: "run budget of $0.25 spent" })
      expect(failure(runId)).toMatchObject({ cause: "subflow", costUsd: 0.25 })
    })
  })

  describe("a parent let go mid-child and run again", () => {
    let calls: unknown[]
    let asked: unknown[]
    let hang: boolean
    let reached: Promise<void>
    const work = flow("work", [{ id: "do", type: "script", label: "Do", cmd: ["true"], ...at }], [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "do", port: "in" } }])

    // A new engine on the same log, as after a restart; the script hangs on item 2 until it is let go.
    const restart = () => {
      let arrive: () => void
      reached = new Promise(resolve => (arrive = resolve))
      // The hash names the graph as the history keeps it, before the parent's budget is applied.
      const hashOf = (f: Flow) => `${f.id}@${f.policy.budgetUsd}`
      const subflow = new SubflowExecutor({ flows: (id, left) => (left && asked.push(left), flows[id]), hashOf, engine: () => engine, log })
      const script = {
        run: async (_n: unknown, ctx: { data: { trigger: unknown } }, signal: AbortSignal) => {
          calls.push(ctx.data.trigger)
          if (hang && ctx.data.trigger === 2) {
            arrive()
            await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))

            return { kind: "failed" as const, reason: "killed" }
          }

          return { kind: "finished" as const, output: ctx.data.trigger }
        },
      }
      engine = new Engine({ log, executors: { ...basicExecutors, subflow, script }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-subflow-"))) })
    }

    beforeEach(() => {
      flows.work = work
      calls = []
      asked = []
      hang = true
      restart()
    })

    it("goes on with the child Run it left, and reuses the ones that finished", async () => {
      const f = parent({ flow: "work", each: "trigger.items" })
      flows.parent = f
      const runId = engine.start(f, { items: [1, 2, 3] })
      const stop = new AbortController()
      const first = engine.run(runId, stop.signal)
      await reached
      stop.abort(new LetGo("fl0 serve stopped"))

      expect((await first).status).toBe("let-go")
      const left = started().slice(1)
      expect(left.map(c => c.parent)).toEqual([{ runId, nodeId: "sub", index: 0, visit: 0 }, { runId, nodeId: "sub", index: 1, visit: 0 }])
      expect(of(left[1]!.runId, "run.finished")).toEqual([])

      hang = false
      restart()
      engine.adopt(f, runId)
      const outcome = await engine.run(runId)

      expect(outcome.status).toBe("succeeded")
      const children = started().slice(1)
      expect(children.map(c => c.trigger)).toEqual([1, 2, 3])
      expect(children.slice(0, 2)).toEqual(left)
      expect(calls).toEqual([1, 2, 2, 3])
      expect(of(runId, "node.finished").find(e => e.nodeId === "sub")?.output).toEqual(children.map((c, i) => ({ runId: c.runId, status: "succeeded", output: { start: i + 1, do: i + 1 } })))
      expect(children.map(c => of(c.runId, "run.finished").length)).toEqual([1, 1, 1])
    })

    it("names each child Run's graph by hash, and asks for that graph to go on with a child it left", async () => {
      const f = parent({ flow: "work", each: "trigger.items" }, "parent", { policy: { budgetUsd: 4, reserveUsd: 0 } })
      flows.parent = f
      const runId = engine.start(f, { items: [1, 2] })
      const stop = new AbortController()
      const first = engine.run(runId, stop.signal)
      await reached
      stop.abort(new LetGo("fl0 serve stopped"))
      await first

      const left = started().slice(1)
      expect(left.map(c => c.flowHash)).toEqual(["work@5", "work@5"])

      hang = false
      restart()
      engine.adopt(f, runId)
      await engine.run(runId)

      expect(asked).toEqual([{ runId: left[1]!.runId, version: 1, hash: "work@5" }])
    })

    it("starts new child Runs each time the node runs again", async () => {
      hang = false
      const again = { edges: [{ id: "back", from: { node: "sub", port: "out" }, to: { node: "sub", port: "in" }, maxTraversals: 1 }] }
      const { runId } = await run(parent({ flow: "work", input: { n: "{{edges.back.traversals}}" } }, "parent", again), {})

      expect(started().slice(1).map(c => c.parent)).toEqual([{ runId, nodeId: "sub", index: 0, visit: 0 }, { runId, nodeId: "sub", index: 0, visit: 1 }])
    })
  })

  describe("an agent with session: resume in a child Run", () => {
    // What each call to build would resume, by the agent executor's rule, and the trigger it ran on.
    let resumed: { trigger: unknown; resume: string | undefined }[]
    let n: number
    let hangOn: unknown
    // build finishes with no session on this trigger.
    let sessionless: unknown
    let reached: Promise<void>
    const builder = (session: "resume" | "fresh") =>
      flow(`builder-${session}`, [{ id: "build", type: "agent", label: "Build", prompt: "go", output: { type: "object" }, session, ...at }], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }])

    // A new engine on the same log, as after a restart; build hangs on the trigger hangOn until it is let go.
    const restart = () => {
      let arrive: () => void
      reached = new Promise(resolve => (arrive = resolve))
      const agent = {
        run: async (node: { session: string }, ctx: { data: { trigger: unknown }; session?: string; resumeSession?: string }, signal: AbortSignal) => {
          if (hangOn !== undefined && JSON.stringify(ctx.data.trigger) === JSON.stringify(hangOn)) {
            arrive()
            await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))

            return { kind: "failed" as const, reason: "killed" }
          }
          resumed.push({ trigger: ctx.data.trigger, resume: ctx.resumeSession ?? (node.session === "resume" ? ctx.session : undefined) })

          if (sessionless !== undefined && JSON.stringify(ctx.data.trigger) === JSON.stringify(sessionless)) return { kind: "finished" as const, output: null, costUsd: 0.1 }

          return { kind: "finished" as const, output: null, costUsd: 0.1, sessionId: `s${++n}` }
        },
      }
      const subflow = new SubflowExecutor({ flows: id => flows[id], engine: () => engine, log })
      engine = new Engine({ log, executors: { ...basicExecutors, subflow, agent }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-subflow-"))) })
    }

    beforeEach(() => {
      flows["builder-resume"] = builder("resume")
      flows["builder-fresh"] = builder("fresh")
      resumed = []
      n = 0
      hangOn = undefined
      sessionless = undefined
      restart()
    })

    const loop = (child: string, sub: Record<string, unknown> = {}) =>
      parent({ flow: child, input: { visit: "{{edges.back.traversals}}" }, ...sub }, "parent", { edges: [{ id: "back", from: { node: "sub", port: "out" }, to: { node: "sub", port: "in" }, maxTraversals: 1 }] })

    it("carries on, on the subflow Node's next visit, the session its Node left in the previous child Run", async () => {
      const { outcome } = await run(loop("builder-resume"), {})

      expect(outcome.status).toBe("succeeded")
      const children = started().slice(1)
      expect(new Set(children.map(c => c.runId)).size).toBe(2)
      expect(resumed).toEqual([{ trigger: { visit: 0 }, resume: undefined }, { trigger: { visit: 1 }, resume: "s1" }])
    })

    it("carries none with session: fresh", async () => {
      await run(loop("builder-fresh"), {})

      expect(resumed.map(r => r.resume)).toEqual([undefined, undefined])
    })

    it("carries none across subflow Nodes, parent Runs, or to a Flow run on its own", async () => {
      const two = flow(
        "two",
        [{ id: "sub-one", type: "subflow", label: "Sub 1", flow: "builder-resume", ...at }, { id: "sub-two", type: "subflow", label: "Sub 2", flow: "builder-resume", ...at }, { id: "done", type: "end", label: "Done", ...at }],
        [{ id: "s-one", from: { node: "start", port: "out" }, to: { node: "sub-one", port: "in" } }, { id: "one-two", from: { node: "sub-one", port: "out" }, to: { node: "sub-two", port: "in" } }, { id: "two-d", from: { node: "sub-two", port: "out" }, to: { node: "done", port: "in" } }],
      )
      await run(two, {})
      await run(parent({ flow: "builder-resume" }), {})
      await run(parent({ flow: "builder-resume" }), {})
      await run(flows["builder-resume"]!, {})

      expect(resumed.map(r => r.resume)).toEqual([undefined, undefined, undefined, undefined, undefined])
    })

    it("carries the session of its own subflow Node, not one another subflow Node started later", async () => {
      const crossed = flow(
        "crossed",
        [{ id: "sub-one", type: "subflow", label: "Sub 1", flow: "builder-resume", input: { node: "one" }, ...at }, { id: "sub-two", type: "subflow", label: "Sub 2", flow: "builder-resume", input: { node: "two" }, ...at }, { id: "done", type: "end", label: "Done", ...at }],
        [{ id: "s-two", from: { node: "start", port: "out" }, to: { node: "sub-two", port: "in" } }, { id: "two-one", from: { node: "sub-two", port: "out" }, to: { node: "sub-one", port: "in" } }, { id: "back", from: { node: "sub-one", port: "out" }, to: { node: "sub-two", port: "in" }, maxTraversals: 1 }, { id: "one-d", from: { node: "sub-one", port: "out" }, to: { node: "done", port: "in" } }],
      )
      await run(crossed, {})

      expect(resumed).toEqual([
        { trigger: { node: "two" }, resume: undefined },
        { trigger: { node: "one" }, resume: undefined },
        { trigger: { node: "two" }, resume: "s1" },
        { trigger: { node: "one" }, resume: "s2" },
      ])
    })

    it("carries none when the previous child Run's Node left none, though an earlier one did", async () => {
      sessionless = { visit: 1 }
      await run(parent({ flow: "builder-resume", input: { visit: "{{edges.back.traversals}}" } }, "parent", { edges: [{ id: "back", from: { node: "sub", port: "out" }, to: { node: "sub", port: "in" }, maxTraversals: 2 }] }), {})

      expect(resumed).toEqual([
        { trigger: { visit: 0 }, resume: undefined },
        { trigger: { visit: 1 }, resume: "s1" },
        { trigger: { visit: 2 }, resume: undefined },
      ])
    })

    it("carries each item's session to the same item on the next visit", async () => {
      await run(loop("builder-resume", { each: "trigger.items", input: { item: "{{item}}", visit: "{{edges.back.traversals}}" } }), { items: ["a", "b"] })

      expect(resumed).toEqual([
        { trigger: { item: "a", visit: 0 }, resume: undefined },
        { trigger: { item: "b", visit: 0 }, resume: undefined },
        { trigger: { item: "a", visit: 1 }, resume: "s1" },
        { trigger: { item: "b", visit: 1 }, resume: "s2" },
      ])
    })

    it("still carries it after the engine restarts between the two visits", async () => {
      hangOn = { visit: 1 }
      const f = loop("builder-resume")
      flows.parent = f
      const runId = engine.start(f, {})
      const stop = new AbortController()
      const first = engine.run(runId, stop.signal)
      await reached
      stop.abort(new LetGo("fl0 serve stopped"))
      expect((await first).status).toBe("let-go")

      hangOn = undefined
      restart()
      engine.adopt(f, runId)
      const outcome = await engine.run(runId)

      expect(outcome.status).toBe("succeeded")
      expect(resumed).toEqual([{ trigger: { visit: 0 }, resume: undefined }, { trigger: { visit: 1 }, resume: "s1" }])
    })
  })
})

describe("SubflowExecutor with a Subflow child", () => {
  const sub = (outputs: unknown[]) => Flow.parse({
    id: "halve", name: "halve", version: 1, kind: "subflow", policy: { budgetUsd: 5 },
    nodes: [{ ...start, inputs: [{ key: "n", type: "number", required: true }, { key: "tag", type: "string" }] },
      { id: "half", type: "decision", label: "Half", mode: "expr", expr: "trigger.n / 2", ...at }],
    edges: [{ id: "s-h", from: { node: "start", port: "out" }, to: { node: "half", port: "in" } }],
    outputs,
  })
  let log: MemoryEventLog
  let engine: Engine
  let flows: Record<string, Flow>

  beforeEach(() => {
    log = new MemoryEventLog()
    flows = { halve: sub([{ key: "half", type: "number", value: "{{nodes.half.output}}" }, { key: "label", type: "string", value: "n={{trigger.n}}" }]) }
    const subflow = new SubflowExecutor({ flows: id => flows[id], engine: () => engine, log })
    engine = new Engine({ log, executors: { ...basicExecutors, subflow }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-subflow-"))) })
  })

  const run = async (input: Record<string, string>, trigger: unknown = {}) => {
    const f = parent({ flow: "halve", input })
    const runId = engine.start(f, trigger)
    await engine.run(runId)

    return runId
  }
  const node = (runId: string) => log.read(runId).find(e => (e.kind === "node.finished" || e.kind === "node.failed") && e.nodeId === "sub")

  it("fails with subflow:input, naming the key, when a required input is missing", async () => {
    const runId = await run({ tag: "x" })
    expect(node(runId)).toMatchObject({ kind: "node.failed", cause: "subflow:input", reason: expect.stringContaining("input n") })
    expect(log.children(runId)).toHaveLength(0)
  })

  it("fails with subflow:input for an undeclared key or a value of the wrong type", async () => {
    expect(node(await run({ n: "4", extra: "1" }))).toMatchObject({ cause: "subflow:input", reason: expect.stringContaining("input extra") })
    expect(node(await run({ n: "four" }))).toMatchObject({ cause: "subflow:input", reason: expect.stringContaining("input n") })
  })

  it("outputs the declared outputs, typed, and logs the child Run's id on the node", async () => {
    const runId = await run({ n: "{{trigger.count}}" }, { count: 8 })
    const finished = node(runId)
    expect(finished).toMatchObject({ kind: "node.finished", output: { half: 4, label: "n=8" } })
    const [child] = log.children(runId)
    const logged = log.read(runId).flatMap(e => (e.kind === "node.log" && e.nodeId === "sub" ? [e.entry] : []))
    expect(logged).toContainEqual(expect.objectContaining({ kind: "child", runId: child!.runId, status: "succeeded" }))
  })

  it("with each, gives each item's entry the declared outputs as its output", async () => {
    const f = parent({ flow: "halve", each: "trigger.ns", input: { n: "{{item}}" } })
    const runId = engine.start(f, { ns: [2, 6] })
    await engine.run(runId)
    const children = log.children(runId)
    expect(node(runId)).toMatchObject({ kind: "node.finished", output: [
      { runId: children[0]!.runId, status: "succeeded", output: { half: 1, label: "n=2" } },
      { runId: children[1]!.runId, status: "succeeded", output: { half: 3, label: "n=6" } },
    ] })
  })

  it("keeps a child with no kind's output as { runId, status, output } by node", async () => {
    flows.halve = Flow.parse({ ...sub([]), kind: undefined, outputs: undefined })
    const runId = await run({ n: "{{trigger.count}}" }, { count: 4 })
    expect(node(runId)).toMatchObject({ kind: "node.finished", output: { runId: log.children(runId)[0]!.runId, status: "succeeded", output: { half: 2 } } })
  })

  it("gives a Subflow none of the parent's trigger when the node has no input", async () => {
    flows.halve = Flow.parse({ ...sub([{ key: "tag", type: "string", value: "[{{trigger.tag}}]" }]), nodes: [{ ...start, inputs: [{ key: "tag", type: "string" }] }], edges: [] })
    const runId = engine.start(parent({ flow: "halve" }), { ticket: "TST-1" })
    await engine.run(runId)
    expect(node(runId)).toMatchObject({ kind: "node.finished", output: { tag: "[]" } })
    expect(log.read(log.children(runId)[0]!.runId).find(e => e.kind === "run.started")).toMatchObject({ trigger: {} })
  })

  it("fails with subflow:output, naming the key, when an output has the wrong type", async () => {
    flows.halve = sub([{ key: "ok", type: "boolean", value: "{{nodes.half.output}}" }])
    expect(node(await run({ n: "4" }))).toMatchObject({ kind: "node.failed", cause: "subflow:output", reason: expect.stringContaining("output ok") })
  })
})
