import { describe, expect, it } from "vitest"
import type { RunEventView } from "./runLog.ts"
import { buildTimeline } from "./timeline.ts"

const T0 = Date.parse("2027-01-01T10:00:00.000Z")
const min = (m: number) => T0 + m * 60_000
let seq = 0
const at = (m: number, e: Record<string, unknown>) => ({ runId: "r1", seq: ++seq, at: new Date(min(m)).toISOString(), ...e }) as RunEventView
const kinds = (bar: { segments: { kind: string; from: number; to: number }[] }) => bar.segments.map(s => [s.kind, (s.from - T0) / 60_000, (s.to - T0) / 60_000])

describe("buildTimeline", () => {
  it("starts a queued agent's bar with a queued segment, then running", () => {
    const tl = buildTimeline([
      at(0, { kind: "run.started" }),
      at(1, { kind: "node.queued", nodeId: "build", provider: "claude", holders: [] }),
      at(4, { kind: "node.started", nodeId: "build" }),
      at(9, { kind: "node.finished", nodeId: "build", costUsd: 0.5 }),
      at(9, { kind: "run.finished", status: "succeeded" }),
    ], min(30))

    expect(tl.rows).toHaveLength(1)
    const bar = tl.rows[0]!.bars[0]!
    expect(kinds(bar)).toEqual([["queued", 1, 4], ["running", 4, 9]])
    expect(bar).toMatchObject({ attempt: 1, costUsd: 0.5 })
    expect(bar.failed).toBeUndefined()
    expect([tl.from, tl.to]).toEqual([min(0), min(9)])
    expect(tl.live).toBe(false)
  })

  it("draws a human Node's wait until its answer as waiting", () => {
    const tl = buildTimeline([
      at(0, { kind: "run.started" }),
      at(0, { kind: "node.started", nodeId: "ask" }),
      at(1, { kind: "node.waiting", nodeId: "ask", until: "x" }),
      at(20, { kind: "node.answered", nodeId: "ask" }),
      at(20, { kind: "node.finished", nodeId: "ask", costUsd: 0 }),
    ], min(30))

    expect(kinds(tl.rows[0]!.bars[0]!)).toEqual([["running", 0, 1], ["waiting", 1, 20]])
  })

  it("marks a failed attempt and backs off before the next one, on the same row", () => {
    const tl = buildTimeline([
      at(0, { kind: "node.started", nodeId: "build" }),
      at(2, { kind: "node.retrying", nodeId: "build", attempt: 1, delaySec: 60, reason: "flaky", costUsd: 0.2 }),
      at(3, { kind: "node.started", nodeId: "build" }),
      at(5, { kind: "node.failed", nodeId: "build", reason: "red", costUsd: 0.3 }),
    ], min(30))

    const [first, second] = tl.rows[0]!.bars
    expect(tl.rows).toHaveLength(1)
    expect(first).toMatchObject({ attempt: 1, failed: true, costUsd: 0.2 })
    expect(kinds(first!)).toEqual([["running", 0, 2]])
    expect(second).toMatchObject({ attempt: 2, failed: true, costUsd: 0.3 })
    expect(kinds(second!)).toEqual([["backoff", 2, 3], ["running", 3, 5]])
  })

  it("gives each visit of a Node its own row, in start order, numbering attempts across visits", () => {
    const tl = buildTimeline([
      at(0, { kind: "node.started", nodeId: "plan" }),
      at(1, { kind: "node.started", nodeId: "review" }),
      at(2, { kind: "node.finished", nodeId: "plan", costUsd: 0 }),
      at(3, { kind: "node.finished", nodeId: "review", costUsd: 0 }),
      at(4, { kind: "node.started", nodeId: "plan" }),
      at(5, { kind: "node.finished", nodeId: "plan", costUsd: 0 }),
    ], min(30))

    expect(tl.rows.map(r => [r.nodeId, r.visit, r.bars[0]!.attempt])).toEqual([["plan", 1, 1], ["review", 1, 1], ["plan", 2, 2]])
  })

  it("marks limit changes, stops and retries, and the gap while the Run was stopped", () => {
    const tl = buildTimeline([
      at(0, { kind: "run.started" }),
      at(0, { kind: "node.started", nodeId: "build" }),
      at(1, { kind: "run.limits", nodes: { build: { agents: 2 } }, by: "alex" }),
      at(2, { kind: "run.finished", status: "stopped", reason: "stopped by alex" }),
      at(6, { kind: "run.retried", from: "build", by: "alex" }),
      at(6, { kind: "node.started", nodeId: "build" }),
      at(8, { kind: "node.finished", nodeId: "build", costUsd: 0 }),
      at(8, { kind: "run.finished", status: "succeeded" }),
    ], min(30))

    expect(tl.markers.map(m => [m.kind, (m.at - T0) / 60_000])).toEqual([["limit", 1], ["stop", 2], ["retry", 6]])
    expect(tl.markers[0]!.label).toContain("agents 2")
    expect(tl.stopped).toEqual([{ from: min(2), to: min(6) }])
    expect(tl.rows[0]!.bars[0]).toMatchObject({ stopped: true, to: min(2) })
    expect(tl.rows.map(r => r.bars.length)).toEqual([1, 1])
  })

  it("keeps a bar queued and never started, unstarted, without taking an attempt's number", () => {
    const tl = buildTimeline([
      at(0, { kind: "node.started", nodeId: "build" }),
      at(1, { kind: "node.finished", nodeId: "build", costUsd: 0 }),
      at(1, { kind: "node.queued", nodeId: "build", provider: "claude", holders: [] }),
      at(4, { kind: "run.finished", status: "stopped" }),
    ], min(30))

    const bar = tl.rows[1]!.bars[0]!
    expect(bar).toMatchObject({ started: false, stopped: true })
    expect(kinds(bar)).toEqual([["queued", 1, 4]])
    expect(tl.rows[0]!.bars[0]!.started).toBe(true)
  })

  it("keeps a stop partway through a retry's backoff as backoff, unstarted, with the failure on the attempt before", () => {
    const tl = buildTimeline([
      at(0, { kind: "node.started", nodeId: "build" }),
      at(2, { kind: "node.retrying", nodeId: "build", attempt: 1, delaySec: 600, reason: "flaky", costUsd: 0.2 }),
      at(5, { kind: "node.failed", nodeId: "build", reason: "flaky" }),
      at(5, { kind: "run.finished", status: "stopped" }),
    ], min(30))

    const [failed, backoff] = tl.rows[0]!.bars
    expect(failed).toMatchObject({ attempt: 1, failed: true, started: true, costUsd: 0.2 })
    expect(backoff).toMatchObject({ started: false, to: min(5) })
    expect(backoff!.failed).toBeUndefined()
    expect(kinds(backoff!)).toEqual([["backoff", 2, 5]])
  })

  it("marks a backoff the Run's stop cut short as stopped, where it was stopped", () => {
    const tl = buildTimeline([
      at(0, { kind: "node.started", nodeId: "build" }),
      at(2, { kind: "node.retrying", nodeId: "build", attempt: 1, delaySec: 600, reason: "flaky" }),
      at(4, { kind: "run.finished", status: "stopped" }),
    ], min(30))

    expect(tl.rows[0]!.bars[1]).toMatchObject({ started: false, stopped: true, to: min(4) })
  })

  it("marks a human Node that timed out with no timeout Edge as failed, on the bar that ends waiting", () => {
    const tl = buildTimeline([
      at(0, { kind: "node.started", nodeId: "ask" }),
      at(1, { kind: "node.waiting", nodeId: "ask", until: "x" }),
      at(60, { kind: "node.timed-out", nodeId: "ask", reason: "no answer" }),
      at(60, { kind: "node.failed", nodeId: "ask", reason: "no answer", costUsd: 0.05 }),
    ], min(90))

    expect(tl.rows).toHaveLength(1)
    const [bar] = tl.rows[0]!.bars
    expect(tl.rows[0]!.bars).toHaveLength(1)
    expect(kinds(bar!)).toEqual([["running", 0, 1], ["waiting", 1, 60]])
    expect(bar).toMatchObject({ failed: true, costUsd: 0.05, to: min(60) })
  })

  it("leaves a human Node that timed out onto its timeout Edge unfailed, and a later visit its own row", () => {
    const tl = buildTimeline([
      at(0, { kind: "node.started", nodeId: "ask" }),
      at(1, { kind: "node.waiting", nodeId: "ask", until: "x" }),
      at(60, { kind: "node.timed-out", nodeId: "ask", reason: "no answer", port: "timeout" }),
      at(61, { kind: "node.started", nodeId: "nudge" }),
      at(62, { kind: "node.finished", nodeId: "nudge", costUsd: 0 }),
      at(63, { kind: "node.started", nodeId: "ask" }),
      at(64, { kind: "node.failed", nodeId: "ask", reason: "no" }),
    ], min(90))

    expect(tl.rows.map(r => r.key)).toEqual(["ask#1", "nudge#1", "ask#2"])
    expect(tl.rows[0]!.bars[0]!.failed).toBeUndefined()
    expect(tl.rows[2]!.bars[0]!.failed).toBe(true)
  })

  it("gives the queue time of a Node started again after being let go to the new attempt", () => {
    const tl = buildTimeline([
      at(0, { kind: "node.started", nodeId: "build" }),
      at(3, { kind: "node.queued", nodeId: "build", provider: "claude", holders: [] }),
      at(5, { kind: "node.started", nodeId: "build" }),
      at(8, { kind: "node.finished", nodeId: "build", costUsd: 0.4 }),
    ], min(30))

    const [first, second] = tl.rows[0]!.bars
    expect(first).toMatchObject({ attempt: 1, stopped: true, to: min(3) })
    expect(kinds(first!)).toEqual([["running", 0, 3]])
    expect(second).toMatchObject({ attempt: 2, costUsd: 0.4 })
    expect(kinds(second!)).toEqual([["queued", 3, 5], ["running", 5, 8]])
  })

  it("runs a bar still going up to now", () => {
    const tl = buildTimeline([at(0, { kind: "run.started" }), at(0, { kind: "node.started", nodeId: "build" })], min(7))

    expect(tl.live).toBe(true)
    expect(tl.to).toBe(min(7))
    expect(tl.rows[0]!.bars[0]).toMatchObject({ open: true, to: min(7) })
  })

  it("keeps the child Runs a subflow Node started, to fold open", () => {
    const tl = buildTimeline([
      at(0, { kind: "node.started", nodeId: "each" }),
      at(0, { kind: "node.log", nodeId: "each", entry: { kind: "child", index: 0, total: 1, runId: "c1", status: "running" } }),
      at(3, { kind: "node.log", nodeId: "each", entry: { kind: "child", index: 0, total: 1, runId: "c1", status: "succeeded" } }),
      at(3, { kind: "node.finished", nodeId: "each", costUsd: 0 }),
    ], min(30))

    expect(tl.rows[0]!.children).toEqual(["c1"])
  })

  it("names a wait for a usage limit apart from a backoff", () => {
    const line = buildTimeline([
      at(0, { kind: "run.started" }),
      at(1, { kind: "node.started", nodeId: "build" }),
      at(2, { kind: "node.retrying", nodeId: "build", attempt: 1, delaySec: 7200, reason: "limit", until: new Date(min(122)).toISOString() }),
      at(122, { kind: "node.started", nodeId: "build" }),
      at(125, { kind: "node.finished", nodeId: "build", costUsd: 1 }),
      at(125, { kind: "run.finished", status: "succeeded" }),
    ], min(125))

    expect(line.rows[0]!.bars.map(b => b.segments.map(g => g.kind))).toEqual([["running"], ["limit", "running"]])
  })
})
