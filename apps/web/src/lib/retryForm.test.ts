import type { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import type { RunEventView } from "./runLog.ts"
import { canRetry, retryForm, type RetryLimits } from "./retryForm.ts"

const flow = {
  id: "ticket",
  name: "Ticket to PR",
  nodes: [
    { id: "start", type: "trigger", label: "Ticket ready" },
    { id: "build", type: "agent", label: "Build" },
    { id: "review", type: "agent", label: "Code review", retry: { maxAttempts: 3 } },
    { id: "comment", type: "store", label: "Comment on PR" },
    { id: "blocked", type: "store", label: "Move ticket" },
  ],
  edges: [
    { id: "e1", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } },
    { id: "e2", from: { node: "build", port: "out" }, to: { node: "review", port: "in" } },
    { id: "e3", from: { node: "run", port: "error" }, to: { node: "comment", port: "in" } },
    { id: "e4", from: { node: "comment", port: "out" }, to: { node: "blocked", port: "in" } },
  ],
} as unknown as Flow

let seq = 0
const ev = (kind: string, more: Record<string, unknown> = {}) => ({ runId: "r1", seq: ++seq, at: "2026-12-17T09:00:00Z", kind, ...more }) as RunEventView
const ran = (...ids: string[]) => ids.flatMap(nodeId => [ev("node.started", { nodeId }), ev("node.finished", { nodeId, costUsd: 1 })])

const events = [
  ev("run.started"),
  ...ran("start", "build"),
  ev("node.started", { nodeId: "review" }),
  ev("node.failed", { nodeId: "review", reason: "boom" }),
  ev("edge.taken", { edgeId: "e3", traversal: 1 }),
  ...ran("comment", "blocked"),
  ev("run.finished", { status: "failed" }),
]

const limits: RetryLimits = { spentUsd: 4.8, budget: { usd: 13, flowUsd: 13 }, nodes: { review: { maxAttempts: 3, flow: { maxAttempts: 3 } } } }

describe("canRetry", () => {
  it("offers Retry on a Run that failed, is stuck or was stopped, and on no other", () => {
    expect(["failed", "stuck", "stopped", "succeeded", "running", "waiting"].filter(canRetry)).toEqual(["failed", "stuck", "stopped"])
  })
})

describe("retryForm", () => {
  const form = retryForm({ retry: { retryable: true, from: "review", kept: 4, keptBy: { start: 0, build: 3, review: 4 } }, events, flow, limits })

  it("lists the Nodes that started in this Run, the default first", () => {
    expect(form.startedNodes.map(n => n.id)).toEqual(["review", "start", "build", "comment", "blocked"])
    expect(form.from).toBe("review")
  })

  it("says why the default Node is the default, and that counts restart only after a limit stop", () => {
    expect(form).toMatchObject({ fromNote: "where it stopped", countsNote: null })
    const limited = retryForm({ retry: { retryable: true, from: "build", kept: 1, limitEdge: "review-build" }, events, flow, limits })
    expect(limited).toMatchObject({ from: "build", fromNote: "where the limit stopped it", countsNote: "Edge counts start again from 0" })
  })

  it("says the loop ran out when the default is the Decision whose Edge was spent", () => {
    const spent = retryForm({ retry: { retryable: true, from: "review", kept: 4, spentEdge: "review-build" }, events, flow, limits })
    expect(spent).toMatchObject({ from: "review", fromNote: "the Decision that ran out of rounds", countsNote: "Edge counts start again from 0" })
  })

  it("raises the budget for the budget preset, and leaves it for the others", () => {
    const raised = retryForm({ retry: { retryable: true, from: "review", kept: 4 }, events, flow, limits, preset: "budget" })
    expect(raised.budgetUsd).toBeGreaterThan(limits.budget.usd)
    expect(retryForm({ retry: { retryable: true, from: "review", kept: 4 }, events, flow, limits, preset: "out-of-tries" }).budgetUsd).toBe(limits.budget.usd)
  })

  it("prefills the budget with what is in force, beside what was spent", () => {
    expect(form).toMatchObject({ budgetUsd: 13, spentUsd: 4.8, budgetRequired: false })
  })

  it("takes the attempts for a Node from the Run's limits, beside the Flow's", () => {
    expect(form.attemptsOf("review")).toEqual({ value: 3, flow: 3 })
    expect(form.attemptsOf("build")).toEqual({ value: 1, flow: 1 })
  })

  it("counts what is kept", () => {
    expect(form.kept("review")).toBe(4)
    // The server's count, cut as the engine cuts, not one worked out from the log here.
    expect(form.kept("build")).toBe(3)
    expect(form.kept("start")).toBe(0)
  })

  it("names what the failure path already did, and nothing when it didn't run", () => {
    expect(form.failurePath).toEqual(["comment", "blocked"])
    const quiet = retryForm({ retry: { retryable: true, from: "review", kept: 2 }, events: events.slice(0, 8), flow, limits })
    expect(quiet.failurePath).toEqual([])
  })

  it("after a retry, names only what each failure path ran, not Nodes the retried Run reached through the Flow", () => {
    const rejoining = {
      ...flow,
      nodes: [...flow.nodes, { id: "fix", type: "agent", label: "Fix" }, { id: "ship", type: "agent", label: "Ship" }],
      edges: [...flow.edges.filter(e => e.id !== "e3"), { id: "e3", from: { node: "run", port: "error" }, to: { node: "fix", port: "in" } }, { id: "e5", from: { node: "fix", port: "out" }, to: { node: "build", port: "in" } }, { id: "e6", from: { node: "review", port: "out" }, to: { node: "ship", port: "in" } }],
    } as unknown as Flow
    const twice = [
      ...ran("start", "build"),
      ev("node.started", { nodeId: "review" }), ev("node.failed", { nodeId: "review", reason: "boom" }),
      ev("edge.taken", { edgeId: "e3", traversal: 1 }), ...ran("fix"), ev("run.finished", { status: "failed" }),
      ev("run.retried", { from: "review", by: "alex" }),
      ...ran("review"), ev("node.started", { nodeId: "ship" }), ev("node.failed", { nodeId: "ship", reason: "boom" }), ev("run.finished", { status: "failed" }),
    ]

    expect(retryForm({ retry: { retryable: true, from: "ship" }, events: twice, flow: rejoining, limits }).failurePath)
      .toEqual(["fix"])
  })

  it("names only the Nodes that finished after the failure, in the order they ran, when the failure path loops back", () => {
    const looping = {
      ...flow,
      nodes: [...flow.nodes, { id: "fix", type: "agent", label: "Fix" }],
      edges: [...flow.edges.filter(e => e.id !== "e3"), { id: "e3", from: { node: "run", port: "error" }, to: { node: "fix", port: "in" } }, { id: "e5", from: { node: "fix", port: "out" }, to: { node: "build", port: "in" } }],
    } as unknown as Flow
    const loopEvents = [
      ...ran("start", "build"),
      ev("node.started", { nodeId: "review" }),
      ev("node.failed", { nodeId: "review", reason: "boom" }),
      ev("edge.taken", { edgeId: "e3", traversal: 1 }),
      ...ran("fix", "build"),
      ev("run.finished", { status: "failed" }),
    ]

    expect(retryForm({ retry: { retryable: true, from: "review", kept: 2 }, events: loopEvents, flow: looping, limits }).failurePath)
      .toEqual(["fix", "build"])
    // Build ran before the failure too, but only its run after it counts; without a failure nothing is named.
    expect(retryForm({ retry: { retryable: true, from: "review", kept: 2 }, events: loopEvents.slice(0, 5), flow: looping, limits }).failurePath).toEqual([])
  })

  it("names nothing when only a Node's own failure route ran and the Run's error Edge was never taken", () => {
    const routed = {
      ...flow,
      edges: [...flow.edges, { id: "e6", from: { node: "review", port: "out" }, to: { node: "comment", port: "in" }, on: "failure" }, { id: "e7", from: { node: "comment", port: "out" }, to: { node: "review", port: "in" } }],
    } as unknown as Flow
    const events = [
      ...ran("start", "build"),
      ev("node.started", { nodeId: "review" }),
      ev("node.failed", { nodeId: "review", reason: "boom" }),
      ev("edge.taken", { edgeId: "e6", traversal: 1 }),
      ...ran("comment", "review"),
      ev("node.started", { nodeId: "blocked" }),
      ev("node.failed", { nodeId: "blocked", reason: "boom" }),
      ev("run.finished", { status: "failed" }),
    ]

    expect(retryForm({ retry: { retryable: true, from: "blocked", kept: 4 }, events, flow: routed, limits }).failurePath).toEqual([])
  })

  it("keeps the server's default when a budget stop came before that Node started", () => {
    const between = retryForm({ retry: { retryable: false, from: "review", kept: 2, needs: "budget" }, events: [...ran("start", "build"), ev("run.finished", { status: "stopped" })], flow, limits })

    expect(between.from).toBe("review")
    expect(between.defaultFrom).toBe("review")
    expect(between.startedNodes.map(n => n.id)).toEqual(["review", "start", "build"])
  })

  it("after a budget stop, needs a budget above what was spent and starts it there", () => {
    const stopped = retryForm({ retry: { retryable: false, from: "review", kept: 4, needs: "budget", reason: "spent its budget" }, events, flow, limits: { ...limits, spentUsd: 12.51 } })

    expect(stopped.budgetRequired).toBe(true)
    expect(stopped.budgetUsd).toBe(20)
    expect(stopped.budgetOk(12.51)).toBe(false)
    expect(stopped.budgetOk(13)).toBe(true)
  })
})
