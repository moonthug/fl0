import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow, type FlowNode } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "./engine.ts"
import { MemoryEventLog, type RunEvent } from "./events.ts"
import type { Executors, NodeResult, RunContext } from "./executor.ts"
import { basicExecutors } from "./executors/basic.ts"
import { RunState } from "./state.ts"
import { SharedFolder } from "./workspaces.ts"

const at = { x: 0, y: 0 }
const trigger = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
const schema = { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] }

function flow(nodes: unknown[], edges: unknown[], policy: Record<string, unknown> = { budgetUsd: 5 }) {
  return Flow.parse({ id: "test", name: "Test", version: 1, policy, nodes: [trigger, ...nodes], edges })
}

// start → n1 → n2 → … → n<count>, each a script.
function chain(count: number) {
  const nodes = Array.from({ length: count }, (_, i) => ({ id: `n${i + 1}`, type: "script", label: `N${i + 1}`, cmd: ["true"], ...at }))
  const edges = nodes.map((n, i) => ({ id: `e${i}`, from: { node: i === 0 ? "start" : `n${i}`, port: "out" }, to: { node: n.id, port: "in" } }))

  return { nodes, edges }
}

const limits = (runId: string, fields: Omit<Extract<RunEvent, { kind: "run.limits" }>, "kind" | "runId" | "by">): RunEvent => ({ kind: "run.limits", runId, by: "alex", ...fields })

describe("a Run's limits", () => {
  let log: MemoryEventLog

  beforeEach(() => { log = new MemoryEventLog() })

  function engine(executors: Executors) {
    return new Engine({ log, executors: { ...basicExecutors, ...executors }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-limits-"))), sleep: async () => {} })
  }

  const costing = (costUsd: number) => ({ script: { run: async (): Promise<NodeResult> => ({ kind: "finished", output: {}, costUsd }) } })
  const started = (runId: string) => log.read(runId).filter(e => e.kind === "node.started" && e.nodeId !== "start")

  it("runs past the Flow's budget to the one a run.limits event sets", async () => {
    const { nodes, edges } = chain(15)
    const e = engine(costing(1))
    const runId = e.start(flow(nodes, edges, { budgetUsd: 2 }), {})
    log.append(limits(runId, { budgetUsd: 10 }))

    const outcome = await e.run(runId)

    expect(started(runId)).toHaveLength(10)
    expect(outcome.reason).toContain("run budget of $10 spent")
  })

  it("keeps the Flow's budget without a run.limits event", async () => {
    const { nodes, edges } = chain(15)
    const e = engine(costing(1))
    const runId = e.start(flow(nodes, edges, { budgetUsd: 2 }), {})

    const outcome = await e.run(runId)

    expect(started(runId)).toHaveLength(2)
    expect(outcome.reason).toContain("run budget of $2 spent")
  })

  it("measures an overrun against the budget in force", async () => {
    const { nodes, edges } = chain(1)
    const e = engine(costing(5))
    const runId = e.start(flow(nodes, edges, { budgetUsd: 2 }), {})
    log.append(limits(runId, { budgetUsd: 3 }))

    await e.run(runId)

    expect(log.read(runId).find(ev => ev.kind === "run.finished")).toMatchObject({ overspentUsd: 2 })
  })

  const failing = { script: { run: async (): Promise<NodeResult> => ({ kind: "failed", reason: "flaky", cause: "script" }) } }
  const flaky = flow([{ id: "build", type: "script", label: "Build", cmd: ["false"], retry: { maxAttempts: 2, on: ["script"] }, ...at }], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }])

  it("tries a Node as often as an override of its maxAttempts says", async () => {
    const e = engine(failing)
    const runId = e.start(flaky, {})
    log.append(limits(runId, { nodes: { build: { maxAttempts: 4 } } }))

    await e.run(runId)

    expect(started(runId)).toHaveLength(4)
  })

  it("tries a Node as often as the Flow says without a run.limits event", async () => {
    const e = engine(failing)
    const runId = e.start(flaky, {})

    await e.run(runId)

    expect(started(runId)).toHaveLength(2)
  })

  it("retries a Node with no retry policy on its own failures when an override gives it attempts", async () => {
    // The executor names no cause, so the failure gets the Node type's own: script.
    const e = engine({ script: { run: async (): Promise<NodeResult> => ({ kind: "failed", reason: "flaky" }) } })
    const runId = e.start(flow([{ id: "check", type: "script", label: "Check", cmd: ["false"], ...at }], [{ id: "s-c", from: { node: "start", port: "out" }, to: { node: "check", port: "in" } }]), {})
    log.append(limits(runId, { nodes: { check: { maxAttempts: 3 } } }))

    await e.run(runId)

    expect(started(runId)).toHaveLength(3)
  })

  describe("handed to the agent executor", () => {
    const build = { id: "build", type: "agent", label: "Build", prompt: "go", output: schema, budgetUsd: 1, ...at }
    const agentFlow = flow([build], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }], { budgetUsd: 5 })

    function recording() {
      const handed: { node: FlowNode; ctx: RunContext }[] = []
      const agent = { run: async (node: FlowNode, ctx: RunContext): Promise<NodeResult> => { handed.push({ node, ctx }); return { kind: "finished", output: { summary: "done" } } } }

      return { handed, executors: { agent } as Executors }
    }

    it("is the Node and policy with the limits in force", async () => {
      const { handed, executors } = recording()
      const e = engine(executors)
      const runId = e.start(agentFlow, {})
      log.append(limits(runId, { budgetUsd: 20, nodes: { build: { budgetUsd: 3 } } }))

      await e.run(runId)

      expect(handed[0]!.node).toMatchObject({ id: "build", budgetUsd: 3 })
      expect(handed[0]!.ctx.policy.budgetUsd).toBe(20)
      // Unset reserveUsd is 10% of the budget in force.
      expect(handed[0]!.ctx.remainingUsd).toBe(18)
      expect(agentFlow.nodes.find(n => n.id === "build")).toMatchObject({ budgetUsd: 1 })
    })

    it("is the Flow's Node and policy without a run.limits event", async () => {
      const { handed, executors } = recording()
      const e = engine(executors)
      const runId = e.start(agentFlow, {})

      await e.run(runId)

      expect(handed[0]!.node).toMatchObject({ budgetUsd: 1 })
      expect(handed[0]!.ctx.policy).toEqual(agentFlow.policy)
      expect(handed[0]!.ctx.remainingUsd).toBe(4.5)
    })
  })
})

describe("RunState limits", () => {
  const f = flow([
    { id: "build", type: "agent", label: "Build", prompt: "go", output: schema, budgetUsd: 1, retry: { maxAttempts: 2 }, ...at },
    { id: "check", type: "script", label: "Check", cmd: ["true"], ...at },
  ], [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "b-c", from: { node: "build", port: "out" }, to: { node: "check", port: "in" } }], { budgetUsd: 2 })
  const stamp = (events: RunEvent[]) => events.map((e, i) => ({ ...e, seq: i + 1, at: "" }))

  it("are the Flow's without a run.limits event", () => {
    const state = new RunState(f, "r", stamp([]))

    expect(state.budgetUsd).toBe(2)
    expect(state.policyInForce).toEqual(f.policy)
    expect(state.maxAttemptsOf(f.nodes[1]!)).toBe(2)
    expect(state.nodeBudgetUsd(f.nodes[1]!)).toBe(1)
    expect(state.maxAttemptsOf(f.nodes[2]!)).toBeUndefined()
  })

  it("apply each run.limits event in order, later ones winning field by field", () => {
    const state = new RunState(f, "r", stamp([
      limits("r", { budgetUsd: 10, nodes: { build: { budgetUsd: 4, maxAttempts: 3 } } }),
      limits("r", { nodes: { build: { maxAttempts: 6 } } }),
    ]))
    const build = f.nodes[1]!

    expect(state.budgetUsd).toBe(10)
    expect(state.nodeBudgetUsd(build)).toBe(4)
    expect(state.maxAttemptsOf(build)).toBe(6)
    expect(state.nodeInForce(build)).toMatchObject({ budgetUsd: 4, retry: { maxAttempts: 6 } })
    expect(build).toMatchObject({ budgetUsd: 1, retry: { maxAttempts: 2 } })
    expect(state.policyInForce.budgetUsd).toBe(10)
    expect(state.policyInForce.reserveUsd).toBeUndefined()
  })

  it("give a Node with no retry the attempts an override sets", () => {
    const state = new RunState(f, "r", stamp([limits("r", { nodes: { check: { maxAttempts: 3 } } })]))

    expect(state.maxAttemptsOf(f.nodes[2]!)).toBe(3)
  })
})
