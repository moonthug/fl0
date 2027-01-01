import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow, type FlowNode } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "./engine.ts"
import { MemoryEventLog } from "./events.ts"
import type { Executors, NodeResult } from "./executor.ts"
import { basicExecutors } from "./executors/basic.ts"
import { RunState } from "./state.ts"
import { SharedFolder, type Workspaces } from "./workspaces.ts"

const at = { x: 0, y: 0 }
const trigger = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
const script = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "script", label: id, cmd: ["true"], ...at, ...extra })

function flow(nodes: unknown[], edges: unknown[], policy: Record<string, unknown> = { budgetUsd: 5 }) {
  return Flow.parse({ id: "test", name: "Test", version: 1, policy, nodes: [trigger, ...nodes], edges })
}

// start → a → b → c
const abc = (extraEdges: unknown[] = [], ab: Record<string, unknown> = {}, extraNodes: unknown[] = []) =>
  flow([script("a"), script("b"), script("c"), ...extraNodes], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" }, ...ab }, { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } }, ...extraEdges])

describe("retrying a Run that didn't succeed", () => {
  let log: MemoryEventLog
  let calls: string[]

  beforeEach(() => {
    log = new MemoryEventLog()
    calls = []
  })

  // Each script fails while fails[id] is above zero, and costs costUsd.
  function engine(fails: Record<string, number>, costUsd = 0, workspaces: Workspaces = new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-retry-run-")))) {
    const executors: Executors = {
      ...basicExecutors,
      script: {
        run: async (node: FlowNode): Promise<NodeResult> => {
          calls.push(node.id)
          if ((fails[node.id] ?? 0) > 0) {
            fails[node.id]! -= 1
            return { kind: "failed", reason: `${node.id} broke`, cause: "script", costUsd }
          }

          return { kind: "finished", output: { from: node.id }, costUsd }
        },
      },
      agent: { run: async (node: FlowNode): Promise<NodeResult> => (calls.push(node.id), { kind: "finished", output: true, costUsd: 0 }) },
    }

    return new Engine({ log, executors, workspaces, sleep: async () => {} })
  }

  const kinds = (runId: string, kind: string) => log.read(runId).filter(e => e.kind === kind)
  const finished = (runId: string) => kinds(runId, "run.finished").at(-1)

  it("carries on from the Node that failed, keeping the ones before it", async () => {
    const e = engine({ b: 1 })
    const runId = e.start(abc(), {})
    expect((await e.run(runId)).status).toBe("failed")

    const retried = await e.retry(runId, { by: "alex" })
    if (retried.kind !== "retrying") throw new Error(retried.reason)
    expect(retried).toMatchObject({ from: "b", kept: 2 })

    expect(await retried.done).toMatchObject({ status: "succeeded" })
    expect(calls).toEqual(["a", "b", "b", "c"])
    expect(kinds(runId, "run.started")).toHaveLength(1)
    expect(kinds(runId, "run.retried")).toMatchObject([{ from: "b", by: "alex" }])
    expect(new RunState(abc(), runId, log.read(runId)).finished).toBe(true)
  })

  it("runs from an earlier Node again, taking its edges again within their limits", async () => {
    const f = abc([], { maxTraversals: 1 })
    const e = engine({ b: 1 })
    const runId = e.start(f, {})
    await e.run(runId)

    const retried = await e.retry(runId, { from: "a", by: "alex" })
    if (retried.kind !== "retrying") throw new Error(retried.reason)

    expect(await retried.done).toMatchObject({ status: "succeeded" })
    expect(calls).toEqual(["a", "b", "a", "b", "c"])
    expect(new RunState(f, runId, log.read(runId)).traversals("a-b")).toBe(1)
  })

  it("takes the failure edge again when the retried Run fails again", async () => {
    const f = abc([{ id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }], {}, [script("tell")])
    const e = engine({ b: 2 })
    const runId = e.start(f, {})
    expect((await e.run(runId)).status).toBe("failed")

    const retried = await e.retry(runId, { by: "alex" })
    if (retried.kind !== "retrying") throw new Error(retried.reason)
    expect(retried.from).toBe("b")

    expect(await retried.done).toMatchObject({ status: "failed" })
    expect(kinds(runId, "run.failed-over")).toHaveLength(2)
    expect(calls).toEqual(["a", "b", "tell", "b", "tell"])
  })

  it("refuses a Run stopped on its budget until it is given more, then carries on from the Node that was next", async () => {
    const f = flow([script("a"), script("b"), script("c")], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } }], { budgetUsd: 2 })
    const e = engine({}, 1)
    const runId = e.start(f, {})
    expect((await e.run(runId)).status).toBe("stopped")
    expect(new RunState(f, runId, log.read(runId)).stoppedAt()).toBe("c")

    const refused = await e.retry(runId, { by: "alex" })
    expect(refused).toEqual({ kind: "refused", reason: `run ${runId.slice(0, 8)} stopped on its budget ($2 of $2 spent); add --budget to give it more` })
    expect(kinds(runId, "run.retried")).toHaveLength(0)
    expect(e.retryable(runId)).toMatchObject({ ok: false, from: "c", kept: 3, needs: "budget" })

    const retried = await e.retry(runId, { by: "alex", limits: { budgetUsd: 3 } })
    if (retried.kind !== "retrying") throw new Error(retried.reason)
    expect(retried).toMatchObject({ from: "c", budget: { before: 2, after: 3 } })

    expect(await retried.done).toMatchObject({ status: "succeeded" })
    expect(calls).toEqual(["a", "b", "c"])
    expect(log.read(runId).findIndex(ev => ev.kind === "run.limits")).toBeLessThan(log.read(runId).findIndex(ev => ev.kind === "run.retried"))
  })

  describe("stopped on its budget after taking its failure edge", () => {
    // start → a → b → c, each costing $1 of a $2 budget; `run` fails over to tell, then to a failed End.
    const bad = { id: "bad", type: "end", label: "Bad", outcome: "failed", reason: "gave up", ...at }
    const f = () =>
      flow([script("a"), script("b"), script("c"), script("tell"), bad], [
        { id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } },
        { id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }, { id: "tell-bad", from: { node: "tell", port: "out" }, to: { node: "bad", port: "in" } },
      ], { budgetUsd: 2 })

    it("sets the failure path aside, so the Run succeeds once the Node that was next does", async () => {
      const e = engine({}, 1)
      const runId = e.start(f(), {})
      expect((await e.run(runId)).status).toBe("stopped")
      expect(calls).toEqual(["a", "b", "tell"])

      const retried = await e.retry(runId, { by: "alex", limits: { budgetUsd: 5 } })
      if (retried.kind !== "retrying") throw new Error(retried.reason)
      expect(retried.from).toBe("c")

      expect(await retried.done).toMatchObject({ status: "succeeded" })
      expect(calls).toEqual(["a", "b", "tell", "c"])
      expect(new RunState(f(), runId, log.read(runId)).data().nodes.tell).toBeUndefined()
    })

    it("runs the failure path again when the retried Run fails again", async () => {
      const e = engine({ c: 1 }, 1)
      const runId = e.start(f(), {})
      await e.run(runId)

      const retried = await e.retry(runId, { by: "alex", limits: { budgetUsd: 5 } })
      if (retried.kind !== "retrying") throw new Error(retried.reason)

      expect(await retried.done).toMatchObject({ status: "failed" })
      expect(calls).toEqual(["a", "b", "tell", "c", "tell"])
    })
  })

  it("refuses a Run whose next agent was refused for too little budget, though not all of it is spent, until it is given more", async () => {
    const build = { id: "build", type: "agent", label: "Build", prompt: "go", output: {}, ...at }
    const f = flow([script("a"), build], [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-build", from: { node: "a", port: "out" }, to: { node: "build", port: "in" } }], { budgetUsd: 5 })
    const e = engine({}, 4.5)
    const runId = e.start(f, {})
    expect(await e.run(runId)).toMatchObject({ status: "stopped", reason: expect.stringContaining("build not started: $0.50 left") })

    expect(await e.retry(runId, { by: "alex" })).toEqual({ kind: "refused", reason: `run ${runId.slice(0, 8)} stopped on its budget ($4.5 of $5 spent); add --budget to give it more` })
    expect(e.retryable(runId)).toMatchObject({ ok: false, from: "build", needs: "budget" })
    expect(kinds(runId, "run.retried")).toHaveLength(0)

    const retried = await e.retry(runId, { by: "alex", limits: { budgetUsd: 7 } })
    if (retried.kind !== "retrying") throw new Error(retried.reason)
    expect(await retried.done).toMatchObject({ status: "succeeded" })
    expect(calls).toEqual(["a", "build"])
  })

  it("still counts what the attempts it set aside cost", async () => {
    const e = engine({ b: 1 }, 1)
    const runId = e.start(abc(), {})
    await e.run(runId)
    const retried = await e.retry(runId, { by: "alex" })
    if (retried.kind !== "retrying") throw new Error(retried.reason)
    await retried.done

    expect(new RunState(abc(), runId, log.read(runId)).spentUsd).toBe(4)
  })

  it("stops a retried Run that is waiting on a person, though its log has a run.finished from before the retry", async () => {
    const ask = { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ship it?", timeoutMin: 30, ...at }
    const f = abc([{ id: "c-ask", from: { node: "c", port: "out" }, to: { node: "ask", port: "in" } }], {}, [ask])
    const e = engine({ b: 1 })
    const runId = e.start(f, {})
    await e.run(runId)

    const retried = await e.retry(runId, { by: "alex" })
    if (retried.kind !== "retrying") throw new Error(retried.reason)
    expect(await retried.done).toMatchObject({ status: "waiting" })

    expect(await e.stop(runId, "stopped by alex")).toMatchObject({ status: "stopped" })
    expect(finished(runId)).toMatchObject({ status: "stopped", reason: "stopped by alex" })
    expect(new RunState(f, runId, log.read(runId)).waiting()).toEqual([])
  })

  describe("in a loop", () => {
    // start → build → review, which sends it back to build once, then on to ship; review fails on its second pass.
    const loop = () =>
      flow([script("build"), script("review"), script("ship")], [
        { id: "s-build", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } },
        { id: "build-review", from: { node: "build", port: "out" }, to: { node: "review", port: "in" } },
        { id: "review-build", from: { node: "review", port: "out" }, to: { node: "build", port: "in" }, when: "edges.`review-build`.traversals < 1" },
        { id: "review-ship", from: { node: "review", port: "out" }, to: { node: "ship", port: "in" }, when: "edges.`review-build`.traversals >= 1" },
      ])
    function loopEngine() {
      let reviews = 0
      const script = {
        run: async (node: FlowNode): Promise<NodeResult> => {
          calls.push(node.id)
          if (node.id === "review" && ++reviews === 2) return { kind: "failed", reason: "review broke", cause: "script" }

          return { kind: "finished", output: {}, costUsd: 0 }
        },
      }

      return new Engine({ log, executors: { ...basicExecutors, script }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-retry-run-"))), sleep: async () => {} })
    }

    it("carries on from the pass that failed, with every Edge counted from 0 again", async () => {
      const f = loop()
      const e = loopEngine()
      const runId = e.start(f, {})
      expect((await e.run(runId)).status).toBe("failed")
      expect(e.retryable(runId)).toMatchObject({ ok: true, from: "review", kept: 2 })

      const retried = await e.retry(runId, { by: "alex" })
      if (retried.kind !== "retrying") throw new Error(retried.reason)
      expect(await retried.done).toMatchObject({ status: "succeeded" })

      expect(calls).toEqual(["build", "review", "build", "review", "review", "build", "review", "ship"])
      const state = new RunState(f, runId, log.read(runId))
      expect(state.traversals("review-build")).toBe(1)
      expect(state.traversals("build-review")).toBe(1)
    })

    it("runs an earlier Node's last pass again with --from, keeping the passes before it", async () => {
      const f = loop()
      const e = loopEngine()
      const runId = e.start(f, {})
      await e.run(runId)

      const retried = await e.retry(runId, { from: "build", by: "alex" })
      if (retried.kind !== "retrying") throw new Error(retried.reason)
      expect(await retried.done).toMatchObject({ status: "succeeded" })

      expect(calls).toEqual(["build", "review", "build", "review", "build", "review", "build", "review", "ship"])
      expect(new RunState(f, runId, log.read(runId)).traversals("review-build")).toBe(1)
    })
  })

  describe("stopped by an Edge at its maxTraversals", () => {
    // start → build → check, whose fail port sends it back to build, twice at most, and whose pass port ships.
    const loop = (extraEdges: unknown[] = [], extraNodes: unknown[] = []) =>
      flow([script("build"), { ...script("check"), type: "gate" }, script("ship"), ...extraNodes], [
        { id: "s-build", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } },
        { id: "build-check", from: { node: "build", port: "out" }, to: { node: "check", port: "in" } },
        { id: "check-build", from: { node: "check", port: "fail" }, to: { node: "build", port: "in" }, maxTraversals: 2 },
        { id: "check-ship", from: { node: "check", port: "pass" }, to: { node: "ship", port: "in" } },
        ...extraEdges,
      ])
    const round = ["build", "check"]

    // The check passes on its passOn-th time, counted across retries.
    function loopEngine(passOn: number, costUsd = 0) {
      let checks = 0
      const run = async (node: FlowNode): Promise<NodeResult> => {
        calls.push(node.id)
        const output = node.type === "gate" ? { exitCode: ++checks >= passOn ? 0 : 1 } : {}

        return { kind: "finished", output, costUsd }
      }

      return new Engine({ log, executors: { ...basicExecutors, script: { run }, gate: { run } }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-retry-run-"))), sleep: async () => {} })
    }

    it("retries from where that Edge led, and gets the loop's full rounds again", async () => {
      const f = loop()
      const e = loopEngine(Infinity)
      const runId = e.start(f, {})
      const limit = { status: "stuck", reason: "check-build reached its limit of 2" }
      expect(await e.run(runId)).toEqual(limit)
      expect(calls).toEqual([...round, ...round, ...round])
      expect(e.retryable(runId)).toMatchObject({ ok: true, from: "build", limitEdge: "check-build" })

      calls = []
      const retried = await e.retry(runId, { by: "alex" })
      if (retried.kind !== "retrying") throw new Error(retried.reason)
      expect(retried.from).toBe("build")

      expect(await retried.done).toEqual(limit)
      expect(calls).toEqual([...round, ...round, ...round])
      expect(new RunState(f, runId, log.read(runId)).traversals("check-build")).toBe(2)
    })

    it("does so after the Run took its failure edge, and succeeds once the loop does", async () => {
      const f = loop([{ id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } }], [script("tell")])
      const e = loopEngine(6)
      const runId = e.start(f, {})
      expect((await e.run(runId)).status).toBe("stuck")
      expect(e.retryable(runId)).toMatchObject({ ok: true, from: "build", limitEdge: "check-build" })

      const retried = await e.retry(runId, { by: "alex" })
      if (retried.kind !== "retrying") throw new Error(retried.reason)

      expect(await retried.done).toMatchObject({ status: "succeeded" })
      expect(calls).toEqual([...round, ...round, ...round, "tell", ...round, ...round, ...round, "ship"])
    })

    it("names the Edge when the Run needs more budget too", async () => {
      const e = loopEngine(Infinity, 1)
      const runId = e.start({ ...loop(), policy: { budgetUsd: 6 } } as Flow, {})
      await e.run(runId)

      expect(e.retryable(runId)).toMatchObject({ ok: false, needs: "budget", from: "build", limitEdge: "check-build" })
    })

    it("names the Edge when a human Node ran out of timeouts", async () => {
      const ask = { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ship it?", timeoutMin: 30, ...at }
      const f = flow([ask, script("nudge")], [
        { id: "s-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } },
        { id: "ask-nudge", from: { node: "ask", port: "timeout" }, to: { node: "nudge", port: "in" }, maxTraversals: 1 },
        { id: "nudge-ask", from: { node: "nudge", port: "out" }, to: { node: "ask", port: "in" } },
      ])
      const e = engine({})
      const runId = e.start(f, {})
      await e.run(runId)
      await e.timeout(runId, "ask")
      expect(await e.timeout(runId, "ask")).toMatchObject({ status: "stuck" })

      expect(e.retryable(runId)).toMatchObject({ ok: true, from: "nudge", limitEdge: "ask-nudge" })
    })

    it("names no Edge when a Node's failure stopped the Run", async () => {
      const e = engine({ b: 1 })
      const runId = e.start(abc(), {})
      await e.run(runId)

      expect(e.retryable(runId)).toEqual({ ok: true, from: "b", kept: 2 })
    })
  })

  describe("when a Decision's loop Edge ran out and the Run ended at a failed End", () => {
    // start → build → review → verdict; verdict's `changes` case goes back to build twice at most, otherwise to a failed End.
    // `otherwise` can lead to a Node of its own before the End, and the case can read what it likes.
    const reviewLoop = ({ when = "true", note = false }: { when?: string; note?: boolean } = {}) =>
      flow(
        [
          script("build"),
          script("review"),
          { id: "verdict", type: "decision", label: "What did the reviews say?", mode: "switch", cases: [{ id: "changes", when }], ...at },
          { id: "draft", type: "end", label: "Still a draft", outcome: "failed", ...at },
          ...(note ? [script("note")] : []),
        ],
        [
          { id: "s-build", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } },
          { id: "build-review", from: { node: "build", port: "out" }, to: { node: "review", port: "in" } },
          { id: "review-verdict", from: { node: "review", port: "out" }, to: { node: "verdict", port: "in" } },
          { id: "reviews-fail", from: { node: "verdict", port: "changes" }, to: { node: "build", port: "in" }, maxTraversals: 2 },
          ...(note ? [{ id: "verdict-note", from: { node: "verdict", port: "otherwise" }, to: { node: "note", port: "in" } }, { id: "note-draft", from: { node: "note", port: "out" }, to: { node: "draft", port: "in" } }] : [{ id: "verdict-draft", from: { node: "verdict", port: "otherwise" }, to: { node: "draft", port: "in" } }]),
        ],
      )

    // Each review says which round it was; build records the review it was given.
    function reviewEngine(seen: unknown[], fails: string[] = []) {
      let reviews = 0
      const run = async (node: FlowNode, ctx: { data: { nodes: Record<string, { output: unknown }> } }): Promise<NodeResult> => {
        calls.push(node.id)
        if (node.id === "build") seen.push(ctx.data.nodes.review?.output)
        if (fails.includes(node.id)) return { kind: "failed", reason: `${node.id} broke`, cause: "script", costUsd: 0 }

        return { kind: "finished", output: node.id === "review" ? { findings: `round ${++reviews}` } : {}, costUsd: 0 }
      }

      return new Engine({ log, executors: { ...basicExecutors, script: { run } }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-retry-run-"))), sleep: async () => {} })
    }

    it("defaults to the Decision, naming the spent Edge", async () => {
      const e = reviewEngine([])
      const runId = e.start(reviewLoop(), {})
      expect(await e.run(runId)).toMatchObject({ status: "failed" })

      expect(e.retryable(runId)).toMatchObject({ ok: true, from: "verdict", spentEdge: "reviews-fail" })
      expect(e.retryable(runId)).not.toHaveProperty("limitEdge")
    })

    it("goes round the loop again from there, and build gets the last round's review", async () => {
      const seen: unknown[] = []
      const e = reviewEngine(seen)
      const runId = e.start(reviewLoop(), {})
      await e.run(runId)
      expect(seen).toEqual([undefined, { findings: "round 1" }, { findings: "round 2" }])

      calls = []
      const retried = await e.retry(runId, { by: "alex" })
      if (retried.kind !== "retrying") throw new Error(retried.reason)
      expect(retried.from).toBe("verdict")
      expect(await retried.done).toMatchObject({ status: "failed" })

      expect(calls).toEqual(["build", "review", "build", "review"])
      expect(seen.slice(3)).toEqual([{ findings: "round 3" }, { findings: "round 4" }])
    })

    it("still defaults to a Node whose failure stopped the Run after a loop ran out before", async () => {
      const e = reviewEngine([], ["note"])
      const runId = e.start(reviewLoop({ note: true }), {})
      expect(await e.run(runId)).toMatchObject({ status: "failed" })
      expect(log.read(runId).some(ev => ev.kind === "edge.spent")).toBe(true)

      const can = e.retryable(runId)
      expect(can).toMatchObject({ ok: true, from: "note" })
      expect(can).not.toHaveProperty("spentEdge")
    })

    it("asks whether the spent case held of what the Decision was given, not what it chose", async () => {
      // Holds only while the fallback Edge hasn't been taken: true when the Decision chooses, false once it has taken it.
      const e = reviewEngine([])
      const runId = e.start(reviewLoop({ when: "edges.`verdict-draft`.traversals = 0" }), {})
      await e.run(runId)

      expect(e.retryable(runId)).toMatchObject({ ok: true, from: "verdict", spentEdge: "reviews-fail" })
    })

    // build → review → verdict, whose `changes` loop runs out; `otherwise` and any extra Nodes and Edges as given.
    const loopThen = (nodes: unknown[], edges: unknown[]) =>
      flow(
        [
          script("build"),
          script("review"),
          { id: "verdict", type: "decision", label: "What did the reviews say?", mode: "switch", cases: [{ id: "changes", when: "true" }], ...at },
          ...nodes,
        ],
        [
          { id: "s-build", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } },
          { id: "build-review", from: { node: "build", port: "out" }, to: { node: "review", port: "in" } },
          { id: "review-verdict", from: { node: "review", port: "out" }, to: { node: "verdict", port: "in" } },
          { id: "reviews-fail", from: { node: "verdict", port: "changes" }, to: { node: "build", port: "in" }, maxTraversals: 2 },
          ...edges,
        ],
      )

    it("still counts the spent Edge through a Decision with only one way out, as Ticket to PR's What is still open?", async () => {
      const f = loopThen(
        [{ id: "open", type: "decision", label: "What is still open?", mode: "expr", expr: "{'reason': 'out of tries'}", ...at }, { id: "draft", type: "end", label: "Still a draft", outcome: "failed", ...at }],
        [{ id: "verdict-open", from: { node: "verdict", port: "otherwise" }, to: { node: "open", port: "in" } }, { id: "open-draft", from: { node: "open", port: "yes" }, to: { node: "draft", port: "in" } }],
      )
      const e = reviewEngine([])
      const runId = e.start(f, {})
      expect(await e.run(runId)).toMatchObject({ status: "failed" })

      expect(e.retryable(runId)).toMatchObject({ ok: true, from: "verdict", spentEdge: "reviews-fail" })
    })

    it("stays where the Run stopped when a later Decision with a choice sent it to the failed End", async () => {
      const f = loopThen(
        [
          { id: "ship", type: "decision", label: "Ship it?", mode: "expr", expr: "false", ...at },
          { id: "shipped", type: "end", label: "Shipped", ...at },
          { id: "draft", type: "end", label: "Still a draft", outcome: "failed", ...at },
        ],
        [
          { id: "verdict-ship", from: { node: "verdict", port: "otherwise" }, to: { node: "ship", port: "in" } },
          { id: "ship-yes", from: { node: "ship", port: "yes" }, to: { node: "shipped", port: "in" } },
          { id: "ship-no", from: { node: "ship", port: "no" }, to: { node: "draft", port: "in" } },
        ],
      )
      const e = reviewEngine([])
      const runId = e.start(f, {})
      expect(await e.run(runId)).toMatchObject({ status: "failed" })

      const can = e.retryable(runId)
      expect(can).not.toHaveProperty("spentEdge")
      expect(can).not.toMatchObject({ from: "verdict" })
    })

    it("stays where the Run stopped when the failed End was on another branch than the spent loop's", async () => {
      const f = loopThen(
        [script("side"), { id: "good", type: "end", label: "Good", ...at }, { id: "bad", type: "end", label: "Bad", outcome: "failed", ...at }],
        [{ id: "verdict-good", from: { node: "verdict", port: "otherwise" }, to: { node: "good", port: "in" } }, { id: "s-side", from: { node: "start", port: "out" }, to: { node: "side", port: "in" } }, { id: "side-bad", from: { node: "side", port: "out" }, to: { node: "bad", port: "in" } }],
      )
      const e = reviewEngine([])
      const runId = e.start(f, {})
      expect(await e.run(runId)).toMatchObject({ status: "failed" })

      const can = e.retryable(runId)
      expect(can).not.toHaveProperty("spentEdge")
      expect(can).not.toMatchObject({ from: "verdict" })
    })

    it("routes as before when a case passed over fails to evaluate, and records nothing spent", async () => {
      const e = reviewEngine([])
      const runId = e.start(reviewLoop({ when: "edges.`reviews-fail`.traversals < 2 ? true : $error('out of rounds')" }), {})
      expect(await e.run(runId)).toMatchObject({ status: "failed", reason: expect.not.stringContaining("out of rounds") })

      expect(calls).toEqual(["build", "review", "build", "review", "build", "review"])
      expect(log.read(runId).some(ev => ev.kind === "edge.spent")).toBe(false)
    })
  })

  describe("refuses", () => {
    it("a Run that succeeded", async () => {
      const e = engine({})
      const runId = e.start(abc(), {})
      await e.run(runId)

      expect(await e.retry(runId, { by: "alex" })).toEqual({ kind: "refused", reason: `run ${runId.slice(0, 8)} succeeded; there is nothing to retry` })
      expect(e.retryable(runId)).toMatchObject({ ok: false })
    })

    it("a Run still going", async () => {
      const e = engine({})
      const runId = e.start(abc(), {})

      expect(await e.retry(runId, { by: "alex" })).toEqual({ kind: "refused", reason: `run ${runId.slice(0, 8)} is still running; there is nothing to retry yet` })
    })

    it("a Run waiting on a person", async () => {
      const ask = { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ship it?", timeoutMin: 30, ...at }
      const e = engine({})
      const runId = e.start(abc([{ id: "c-ask", from: { node: "c", port: "out" }, to: { node: "ask", port: "in" } }], {}, [ask]), {})
      expect((await e.run(runId)).status).toBe("waiting")

      expect(await e.retry(runId, { by: "alex" })).toEqual({ kind: "refused", reason: `run ${runId.slice(0, 8)} is still waiting; there is nothing to retry yet` })
      expect(e.retryable(runId)).toMatchObject({ ok: false })
      expect(kinds(runId, "run.retried")).toHaveLength(0)
    })

    it("a Node that never started in this Run", async () => {
      const e = engine({ a: 1 })
      const runId = e.start(abc(), {})
      await e.run(runId)

      expect(await e.retry(runId, { from: "c", by: "alex" })).toEqual({ kind: "refused", reason: "c never started in this Run, so it can't be retried from" })
      expect(await e.retry(runId, { from: "nope", by: "alex" })).toMatchObject({ kind: "refused" })
      expect(kinds(runId, "run.retried")).toHaveLength(0)
    })

    it("a Run whose Flow version can't be found", async () => {
      const e = engine({})

      expect(await e.retry("4eb6a602-unknown", { by: "alex" })).toEqual({ kind: "refused", reason: "run 4eb6a602: the Flow version it started on can't be found" })
    })

    it("a Run whose workspace can't be opened again, saying why", async () => {
      let opens = 0
      const workspaces: Workspaces = {
        open: async () => {
          if (opens++ > 0) throw new Error("the branch is gone")
          return { type: "shared", path: "/tmp" }
        },
        close: async () => ({ removed: true }),
      }
      const e = engine({ b: 1 }, 0, workspaces)
      const runId = e.start(abc(), {})
      await e.run(runId)

      expect(await e.retry(runId, { by: "alex" })).toEqual({ kind: "refused", reason: `run ${runId.slice(0, 8)}: its workspace can't be opened again: the branch is gone` })
      expect(kinds(runId, "run.retried")).toHaveLength(0)
    })
  })
})

describe("RunState after run.retried", () => {
  const f = abc()
  const ev = (kind: string, fields: Record<string, unknown> = {}) => ({ kind, runId: "r", ...fields })
  const stamp = (events: Record<string, unknown>[]) => events.map((e, i) => ({ ...e, seq: i + 1, at: "" })) as never

  const failed = [
    ev("run.started", { flowId: "test", flowVersion: 1, trigger: {} }),
    ev("node.started", { nodeId: "start" }), ev("node.finished", { nodeId: "start", output: {}, costUsd: 0 }), ev("edge.taken", { edgeId: "s-a", traversal: 1 }),
    ev("node.started", { nodeId: "a" }), ev("node.finished", { nodeId: "a", output: {}, costUsd: 1 }), ev("edge.taken", { edgeId: "a-b", traversal: 1 }),
    ev("node.started", { nodeId: "b" }), ev("node.failed", { nodeId: "b", reason: "broke", cause: "script", costUsd: 2 }),
    ev("run.finished", { status: "failed", reason: "b: broke" }),
  ]

  it("stops at the Node that failed", () => {
    expect(new RunState(f, "r", stamp(failed)).stoppedAt()).toBe("b")
  })

  it("sets aside the Node retried from and counts every Edge from 0 again", () => {
    const state = new RunState(f, "r", stamp([...failed, ev("run.retried", { from: "b", by: "alex" })]))

    expect(state.finished).toBe(false)
    expect(state.ready().map(n => n.id)).toEqual(["b"])
    expect(state.traversals("a-b")).toBe(0)
    expect(state.data().edges).toMatchObject({ "a-b": { traversals: 0 } })
    expect(state.data().nodes.a).toBeDefined()
    expect(state.data().nodes.b).toBeUndefined()
    expect(state.spentUsd).toBe(3)
    expect(state.startedNodes()).toEqual(new Set(["start", "a", "b"]))
  })
})

describe("RunState.spentEdge with loops on parallel branches", () => {
  const sw = (id: string) => ({ id, type: "decision", label: id, mode: "switch", cases: [{ id: "again", when: "true" }], ...at })
  // start → a → da, whose loop ran out and went on to a failed End; start → b → db, whose loop ran out later and went on to a good one.
  const f = flow(
    [script("a"), sw("da"), { id: "bad", type: "end", label: "Bad", outcome: "failed", ...at }, script("b"), sw("db"), { id: "good", type: "end", label: "Good", ...at }],
    [
      { id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-da", from: { node: "a", port: "out" }, to: { node: "da", port: "in" } }, { id: "da-a", from: { node: "da", port: "again" }, to: { node: "a", port: "in" }, maxTraversals: 1 }, { id: "da-bad", from: { node: "da", port: "otherwise" }, to: { node: "bad", port: "in" } },
      { id: "s-b", from: { node: "start", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-db", from: { node: "b", port: "out" }, to: { node: "db", port: "in" } }, { id: "db-b", from: { node: "db", port: "again" }, to: { node: "b", port: "in" }, maxTraversals: 1 }, { id: "db-good", from: { node: "db", port: "otherwise" }, to: { node: "good", port: "in" } },
    ],
  )
  const ev = (kind: string, fields: Record<string, unknown> = {}) => ({ kind, runId: "r", ...fields })
  const stamp = (events: Record<string, unknown>[]) => events.map((e, i) => ({ ...e, seq: i + 1, at: "" })) as never

  it("finds the loop that led to the failed End, though a later one on another branch ran out too", () => {
    const events = [
      ev("run.started", { flowId: "test", flowVersion: 1, trigger: {} }),
      ev("node.finished", { nodeId: "da", output: { choice: "otherwise", spent: "da-a" } }), ev("edge.spent", { edgeId: "da-a" }), ev("edge.taken", { edgeId: "da-bad", traversal: 1 }),
      ev("node.finished", { nodeId: "db", output: { choice: "otherwise", spent: "db-b" } }), ev("edge.spent", { edgeId: "db-b" }), ev("edge.taken", { edgeId: "db-good", traversal: 1 }),
      ev("node.started", { nodeId: "bad" }), ev("node.finished", { nodeId: "bad", output: {} }),
      ev("node.started", { nodeId: "good" }), ev("node.finished", { nodeId: "good", output: {} }),
      ev("run.finished", { status: "failed", reason: "Bad" }),
    ]

    expect(new RunState(f, "r", stamp(events)).spentEdge()?.id).toBe("da-a")
  })
})
