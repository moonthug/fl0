import { describe, expect, it } from "vitest"
import type { Flow } from "@fl0/graph"
import type { RunEventView } from "./runLog.ts"
import { childrenOf, childRunsOf, childSteps, childSummary, currentStep, failedStep, firstRunning, liveLine, quiet } from "./childRuns.ts"

let seq = 0
const T0 = Date.parse("2027-01-01T10:00:00Z")
const ev = (s: number, e: Record<string, unknown>) => ({ runId: "c1", seq: ++seq, at: new Date(T0 + s * 1000).toISOString(), ...e }) as RunEventView
const started = (s: number, nodeId: string) => ev(s, { kind: "node.started", nodeId })
const log = (s: number, nodeId: string, text: string) => ev(s, { kind: "node.log", nodeId, entry: { kind: "output", stream: "stdout", text } })
const finished = (s: number, nodeId: string) => ev(s, { kind: "node.finished", nodeId, costUsd: 0 })

const flow = {
  nodes: [
    { id: "start", type: "trigger", label: "Start" },
    { id: "lint", type: "script", label: "Lint", timeoutSec: 1800 },
    { id: "fix", type: "agent", label: "Fix" },
    { id: "check", type: "gate", label: "Check" },
    { id: "push", type: "script", label: "Push" },
    { id: "done", type: "end", label: "Done" },
  ],
  edges: [
    { id: "a", from: { node: "start", port: "out" }, to: { node: "lint", port: "in" } },
    { id: "b", from: { node: "lint", port: "out" }, to: { node: "fix", port: "in" } },
    { id: "c", from: { node: "fix", port: "out" }, to: { node: "check", port: "in" } },
    { id: "d", from: { node: "check", port: "pass" }, to: { node: "push", port: "in" } },
    { id: "e", from: { node: "check", port: "fail" }, to: { node: "fix", port: "in" } },
    { id: "f", from: { node: "push", port: "out" }, to: { node: "done", port: "in" } },
  ],
} as unknown as Flow

describe("a step that met a usage limit", () => {
  it("says when it goes on as its newest line, and isn't called quiet", () => {
    const until = new Date(T0 + 7_200_000).toISOString()
    const [step] = childSteps([ev(0, { kind: "node.started", nodeId: "fix" }), ev(1, { kind: "node.retrying", nodeId: "fix", reason: "limit", until })], flow)

    expect(step).toMatchObject({ state: "running", pausedUntil: until })
    expect(step!.lines.at(-1)).toMatch(/^Usage limit reached, goes on at \d\d:\d\d/)
    expect(quiet(step!, T0 + 600_000)).toBeUndefined()
  })
})

describe("childRunsOf", () => {
  it("keeps each child's latest entry, in item order", () => {
    const entries = [
      { kind: "child", index: 1, total: 3, runId: "r1", status: "running" },
      { kind: "text", text: "hi" },
      { kind: "child", index: 0, total: 3, runId: "r0", status: "running" },
      { kind: "child", index: 1, total: 3, runId: "r1", status: "failed" },
    ]
    expect(childRunsOf(entries)).toEqual([
      { index: 0, total: 3, runId: "r0", status: "running" },
      { index: 1, total: 3, runId: "r1", status: "failed" },
    ])
  })
})

describe("childrenOf", () => {
  const child = (s: number, runId: string) => ev(s, { kind: "node.log", nodeId: "fix", entry: { kind: "child", index: 0, total: 1, runId, status: "running" } })
  const events = [started(0, "fix"), child(1, "first"), started(2, "fix"), child(3, "second"), started(4, "fix")]

  it("gives each attempt of a subflow its own child Runs, the latest when none is named", () => {
    expect(childrenOf(events, "fix", 1).map(c => c.runId)).toEqual(["first"])
    expect(childrenOf(events, "fix", 2).map(c => c.runId)).toEqual(["second"])
    expect(childrenOf(events, "fix")).toEqual([])
    expect(childrenOf(events, "lint", 1)).toEqual([])
  })
})

describe("childSummary", () => {
  it("counts several children as done of total, running and queued", () => {
    const kids = [
      { index: 0, total: 5, runId: "a", status: "succeeded" as const },
      { index: 1, total: 5, runId: "b", status: "failed" as const },
      { index: 2, total: 5, runId: "c", status: "running" as const },
      { index: 3, total: 5, runId: "d", status: "running" as const },
    ]
    expect(childSummary(kids)).toBe("2 of 5 · 2 running · 1 queued")
    expect(firstRunning(kids)?.runId).toBe("c")
  })

  it("says nothing for one child", () => {
    expect(childSummary([{ index: 0, total: 1, runId: "a", status: "running" }])).toBeUndefined()
  })
})

describe("childSteps", () => {
  it("ends a step still going when its Run ends without it, with its time held and no question left open", () => {
    const steps = childSteps([started(1, "lint"), finished(2, "lint"), started(3, "fix"), ev(5, { kind: "node.waiting", nodeId: "fix" }), ev(9, { kind: "run.finished", status: "stopped" })], flow)
    expect(steps).toEqual([expect.objectContaining({ nodeId: "lint", state: "finished" }), expect.objectContaining({ nodeId: "fix", state: "stopped", durationMs: 6000 })])
    expect(failedStep(steps)).toBeUndefined()
    expect(liveLine(steps, undefined, "c1")).toBeUndefined()
  })

  it("leaves a question closed by another branch's End as stopped, so a Run that succeeded shows no failure", () => {
    const steps = childSteps([started(1, "lint"), started(1, "fix"), ev(2, { kind: "node.waiting", nodeId: "fix" }), finished(4, "lint"), ev(5, { kind: "run.finished", status: "succeeded" })], flow)
    expect(steps.map(s => [s.nodeId, s.state])).toEqual([["lint", "finished"], ["fix", "stopped"]])
    expect(currentStep(steps)).toBeUndefined()
  })

  it("counts a question that ran out of time as done when its timeout Edge is taken, and as failed when none is", () => {
    const timedOut = [started(0, "fix"), ev(1, { kind: "node.waiting", nodeId: "fix" }), ev(5, { kind: "node.timed-out", nodeId: "fix", reason: "no answer within 5 min", port: "timeout" })]
    const went = childSteps([...timedOut, started(5, "check"), finished(6, "check"), ev(6, { kind: "run.finished", status: "succeeded" })], flow)
    expect(went.map(s => [s.nodeId, s.state])).toEqual([["fix", "finished"], ["check", "finished"]])
    expect(went[0]).toMatchObject({ durationMs: 5000 })

    const failed = childSteps([...timedOut, ev(5, { kind: "node.failed", nodeId: "fix", reason: "no answer within 5 min" }), ev(5, { kind: "run.finished", status: "failed" })], flow)
    expect(failedStep(failed)).toMatchObject({ label: "Fix", reason: "no answer within 5 min", durationMs: 5000 })
  })

  it("drops a step's old failure reason when it runs again and passes", () => {
    const steps = childSteps([started(1, "lint"), ev(2, { kind: "node.failed", nodeId: "lint", reason: "exit 1" }), started(3, "lint"), finished(4, "lint")], flow)
    expect(steps[0]).toMatchObject({ state: "finished", visits: 2 })
    expect(steps[0]!.reason).toBeUndefined()
  })

  it("lists one child's Nodes in the order they ran, without trigger or End, then the one next Node", () => {
    const steps = childSteps([started(0, "start"), finished(0, "start"), started(1, "lint"), log(5, "lint", "ok\nall clean"), finished(6, "lint"), started(7, "fix"), log(9, "fix", "Reading files")], flow)
    expect(steps.map(s => [s.nodeId, s.state])).toEqual([["lint", "finished"], ["fix", "running"], ["check", "next"]])
    expect(steps[0]).toMatchObject({ label: "Lint", durationMs: 5000, lines: ["ok", "all clean"] })
    // Each step keeps its three newest entries, with their kind, for the canvas peek.
    const tools = childSteps([started(0, "fix"), ...["a", "b", "c", "d"].map((f, i) => ev(i + 1, { kind: "node.log", nodeId: "fix", entry: { kind: "tool", tool: "Read", input: f } }))], flow)
    expect(tools[0]!.recent).toEqual([2, 3, 4].map((t, i) => ({ kind: "tool", text: `Read ${"bcd"[i]}`, at: new Date(T0 + t * 1000).toISOString() })))
  })

  it("makes a looped Node one step with its latest state and its visits", () => {
    const steps = childSteps([started(0, "fix"), finished(1, "fix"), started(2, "check"), finished(3, "check"), started(4, "fix")], flow)
    expect(steps.map(s => [s.nodeId, s.state, s.visits])).toEqual([["fix", "running", 2], ["check", "finished", 1]])
  })

  it("shows no next step where a branch could go two ways", () => {
    const steps = childSteps([started(0, "check")], flow)
    expect(steps.map(s => s.nodeId)).toEqual(["check"])
  })

  it("names the step that failed", () => {
    const steps = childSteps([started(0, "lint"), ev(3, { kind: "node.failed", nodeId: "lint", reason: "exit 1" }), ev(3, { kind: "run.finished", status: "failed" })], flow)
    expect(failedStep(steps)).toMatchObject({ label: "Lint", reason: "exit 1" })
    expect(steps.map(s => s.state)).toEqual(["failed"])
  })
})

describe("liveLine", () => {
  it("names the running Node with the newest line, and when it came", () => {
    const steps = childSteps([started(0, "lint"), started(0, "fix"), log(2, "lint", "old"), log(4, "fix", "Editing a.ts")], flow)
    expect(liveLine(steps)).toMatchObject({ path: ["Fix"], line: "Editing a.ts", at: new Date(T0 + 4000).toISOString() })
  })

  it("keeps naming a Node with output over a sibling that started later and has said nothing", () => {
    const steps = childSteps([started(0, "lint"), log(2, "lint", "checking"), started(5, "fix")], flow)
    expect(liveLine(steps)).toMatchObject({ path: ["Lint"], line: "checking" })
  })

  it("names the Node alone before its first line", () => {
    expect(liveLine(childSteps([started(0, "lint")], flow))).toEqual({ path: ["Lint"], nodeId: "lint" })
  })

  it("follows a Subflow inside a Subflow down to the Node doing the work", () => {
    const outer = childSteps([started(0, "fix")], { nodes: [{ id: "fix", type: "subflow", label: "Fix lint" }], edges: [] } as unknown as Flow)
    const inner = liveLine(childSteps([started(0, "lint"), log(3, "lint", "building")], { nodes: [{ id: "lint", type: "script", label: "Build" }], edges: [] } as unknown as Flow))
    expect(liveLine(outer, inner)).toMatchObject({ path: ["Fix lint", "Build"], line: "building" })
  })

  it("says the child waits on a person, with a link to its question", () => {
    const steps = childSteps([started(0, "fix"), ev(1, { kind: "node.waiting", nodeId: "fix", until: "2027-01-02" })], flow)
    expect(liveLine(steps, undefined, "c1")).toMatchObject({ waiting: true, path: ["Fix"], questionLink: expect.stringContaining("c1") })
  })
})

describe("quiet", () => {
  const steps = childSteps([started(0, "lint"), log(10, "lint", "x")], flow)
  it("stays silent under 30 s", () => {
    expect(quiet(steps[0]!, T0 + 39_000)).toBeUndefined()
  })
  it("says how long the step has been quiet, and when it stops", () => {
    expect(quiet(steps[0]!, T0 + 10_000 + 530_000)).toBe("No output for 8m 50s · stops at 30m")
  })
  it("leaves out the stop without a time limit", () => {
    const [fix] = childSteps([started(0, "fix")], flow)
    expect(quiet(fix!, T0 + 60_000)).toBe("No output for 1m 0s")
  })
})

describe("itemName", () => {
  it("names an item by itself, or its name, title, key, path or id, else its number", async () => {
    const { itemName } = await import("./childRuns.ts")
    expect(itemName("packages/web", 0)).toBe("packages/web")
    expect(itemName({ path: "packages/api", n: 1 }, 1)).toBe("packages/api")
    expect(itemName({ n: 1 }, 2)).toBe("item 3")
  })
})
