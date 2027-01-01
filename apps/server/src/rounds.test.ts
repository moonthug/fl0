import { describe, expect, it } from "vitest"
import type { RunEvent, Stamped } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import { nodeLines } from "./logs.ts"
import { withAttempts } from "./rounds.ts"

// install, then build, tests and review, which sends the Run back to build, then ship.
const edge = (id: string, from: string, to: string) => ({ id, from: { node: from, port: "out" }, to: { node: to, port: "in" } })
const FLOW = {
  nodes: [
    { id: "install", type: "script", label: "Install" }, { id: "build", type: "agent", label: "Build" }, { id: "tests", type: "gate", label: "Tests pass" },
    { id: "review", type: "subflow", label: "Code review" }, { id: "ship", type: "end", label: "Ship" },
  ],
  edges: [edge("a", "install", "build"), edge("b", "build", "tests"), edge("b2", "build", "review"), edge("c", "tests", "ship"), edge("d", "review", "ship"), edge("back", "review", "build"), edge("red", "tests", "build")],
} as unknown as Flow

type Step = Omit<RunEvent, "runId"> & Record<string, unknown>
const start = (nodeId: string): Step => ({ kind: "node.started", nodeId })
const end = (nodeId: string, costUsd = 0): Step => ({ kind: "node.finished", nodeId, output: {}, port: "out", costUsd })
const retry = (nodeId: string, reason: string, costUsd = 0): Step => ({ kind: "node.retrying", nodeId, reason, costUsd, attempt: 1, cause: "error", delaySec: 1 })

// Each step a second after the last.
function lines(steps: Step[], given: Flow | null = FLOW) {
  const flow = given ?? undefined
  const events = steps.map((e, i) => ({ runId: "r", ...e, seq: i + 1, at: new Date(Date.UTC(2026, 11, 19, 8, 0, i)).toISOString() })) as unknown as Stamped[]
  const mask = (text: string) => text.replaceAll("s3cret", "****")
  const all = withAttempts(nodeLines(events, flow?.nodes ?? [], mask), events, flow, mask)

  return Object.fromEntries(all.map(l => [l.nodeId, l]))
}

const passes = (line: { attemptLines?: { pass?: number }[] } | undefined) => line?.attemptLines?.map(a => a.pass)

describe("withAttempts", () => {
  it("keeps each retry's own start, time, cost and reason, and how long it waited", () => {
    const { install } = lines([start("install"), retry("install", "timed out: s3cret", 0.1), start("install"), end("install", 0.2)])

    expect(install!.attemptLines).toEqual([
      { attempt: 1, startedAt: "2026-12-19T08:00:00.000Z", durationMs: 1000, costUsd: 0.1, state: "failed", reason: "timed out: ****" },
      { attempt: 2, startedAt: "2026-12-19T08:00:02.000Z", durationMs: 1000, costUsd: 0.2, state: "finished", port: "out", waitedMs: 1000 },
    ])
    expect(install!.loop).toBeUndefined()
  })

  it("starts a pass when a Node of the loop runs again, with a retry inside its pass", () => {
    const run = lines([
      start("install"), end("install"),
      start("build"), end("build"), start("review"), end("review"),
      start("build"), retry("build", "overloaded"), start("build"), end("build"), start("review"),
    ])

    expect(passes(run.build)).toEqual([1, 2, 2])
    expect(passes(run.review)).toEqual([1, 2])
    expect(run.review!.attemptLines![1]).toMatchObject({ state: "running" })
    expect(run.review!.attemptLines![1]!.durationMs).toBeUndefined()
    expect([run.build!.loop, run.review!.loop, run.install!.loop]).toEqual([0, 0, undefined])
    expect(passes(run.install)).toEqual([undefined])
  })

  it("draws no loop until the Run goes round it again", () => {
    const { build } = lines([start("build"), end("build"), start("review"), end("review")])

    expect(build!.loop).toBeUndefined()
    expect(passes(build)).toEqual([undefined])
  })

  it("keeps a Node that ends after the next pass began in the pass it started in", () => {
    const run = lines([
      start("build"), end("build"), start("tests"), start("review"), end("tests"),
      start("build"), end("review"), end("build"), start("review"), end("review"),
    ])

    expect(passes(run.build)).toEqual([1, 2])
    expect(passes(run.review)).toEqual([1, 2])
  })

  it("names who retried the Run on the Nodes run again, in the same pass", () => {
    const run = lines([
      start("build"), end("build"), start("review"), end("review"),
      start("build"), end("build"), start("review"), { kind: "node.failed", nodeId: "review", reason: "down", costUsd: 0.3, cause: "error" }, { kind: "run.finished", status: "failed" },
      { kind: "run.retried", from: "review", by: "sam" }, start("review"), end("review"),
      start("build"),
    ])

    expect(run.review!.attemptLines!.map(a => [a.pass, a.state, a.by])).toEqual([[1, "finished", undefined], [2, "failed", undefined], [2, "finished", "sam"]])
    // build stood through the retry, so its next start is a new pass and no one's retry.
    expect(run.build!.attemptLines!.map(a => [a.pass, a.by])).toEqual([[1, undefined], [2, undefined], [3, undefined]])
  })

  it("closes an attempt the Run's end cut off, and shows an End that failed the Run as failed", () => {
    const run = lines([start("build"), { kind: "run.finished", status: "stopped", reason: "budget spent" }])
    expect(run.build!.attemptLines![0]).toMatchObject({ state: "failed", reason: "budget spent", durationMs: 1000 })

    const { ship } = lines([start("ship"), { kind: "node.finished", nodeId: "ship", output: { outcome: "failed", reason: "no PR" }, costUsd: 0 }])
    expect(ship!.attemptLines![0]).toMatchObject({ state: "failed", reason: "no PR" })
    expect(ship!.attemptLines![0]!.port).toBeUndefined()
  })

  it("counts a Node's visits by themselves when the Run's Flow is gone", () => {
    const { build } = lines([start("build"), end("build"), start("build"), end("build")], null)

    expect(passes(build)).toEqual([1, 2])
    expect(build!.loop).toBeUndefined()
  })
})
