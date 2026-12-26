import { describe, expect, it } from "vitest"
import { compareRuns, deltaTone, formatDelta, lineDiff, nodeStats, nodeVisits, outputText, visitOfAttempt, versionsCompareHref, withLiveEvents, versionsDiffer, versionsLabel } from "./runCompare.ts"
import type { RunDetail, RunEventView } from "./runLog.ts"

let seq = 0
const at = (s: number) => new Date(Date.UTC(2026, 11, 20, 9, 0, s)).toISOString()
const ev = (s: number, e: Record<string, unknown>) => ({ runId: "r", seq: seq++, at: at(s), ...e }) as RunEventView
const visit = (nodeId: string, from: number, to: number, costUsd: number, output: unknown = "ok", port?: string) => [
  ev(from, { kind: "node.started", nodeId }),
  ev(to, { kind: "node.finished", nodeId, costUsd, output, port }),
]
const run = (id: string, flowVersion: number, events: RunEventView[], more: Partial<RunDetail> = {}): RunDetail =>
  ({ id, flowId: "f", flowVersion, status: "succeeded", startedAt: at(0), events, ...more })

const flow = { nodes: [{ id: "triage", label: "Triage" }, { id: "build", label: "Build" }, { id: "review", label: "Review" }, { id: "pr", label: "PR" }] }

const a = run("a1b2c3d4", 17, [...visit("triage", 0, 40, 0.2), ...visit("build", 40, 400, 1.9), ...visit("review", 400, 460, 0.6, "approved: true"), ...visit("pr", 460, 461, 0)])
const b = run("c3d4e5f6", 18, [
  ...visit("triage", 0, 38, 0.21),
  ...visit("build", 38, 578, 3.4),
  ...[0, 1, 2].flatMap(i => visit("review", 600 + i * 100, 650 + i * 100, 1)),
  ev(900, { kind: "node.started", nodeId: "review" }),
  ev(950, { kind: "node.failed", nodeId: "review", reason: "out of tries", costUsd: 2.9 }),
], { status: "failed" })

describe("nodeStats", () => {
  it("counts visits, sums time and cost, keeps the last output", () => {
    expect(nodeStats(a.events, "build")).toMatchObject({ status: "finished", visits: 1, timeMs: 360_000, costUsd: 1.9, output: "ok" })
    expect(nodeStats(b.events, "review")).toMatchObject({ status: "failed", visits: 4, timeMs: 200_000, costUsd: 5.9, output: "ok", outputVisit: 3, reason: "out of tries" })
  })

  it("counts a retry as a try of the same visit, with both tries' time and cost", () => {
    const events = [
      ev(0, { kind: "node.started", nodeId: "build" }),
      ev(30, { kind: "node.retrying", nodeId: "build", reason: "tests red", costUsd: 0.5 }),
      ev(35, { kind: "node.started", nodeId: "build" }),
      ev(95, { kind: "node.finished", nodeId: "build", costUsd: 1, output: "ok" }),
    ]

    expect(nodeStats(events, "build")).toMatchObject({ status: "finished", visits: 1, retries: 1, timeMs: 90_000, costUsd: 1.5, outputVisit: 1 })
  })

  it("takes a human Node that timed out down its timeout port, not as a failure", () => {
    const events = [
      ev(0, { kind: "node.started", nodeId: "ask" }),
      ev(0, { kind: "node.waiting", nodeId: "ask", until: at(60) }),
      ev(60, { kind: "node.timed-out", nodeId: "ask", reason: "no answer within 1 min", port: "timeout" }),
    ]

    expect(nodeStats(events, "ask")).toMatchObject({ status: "finished", visits: 1, timeMs: 60_000, port: "timeout", output: { reason: "no answer within 1 min", kind: "timeout" }, outputVisit: 1 })
    expect(nodeStats(events, "ask").reason).toBeUndefined()
  })

  it("fails a timed-out Node only when the failure follows, as it does with no timeout Edge", () => {
    const events = [
      ev(0, { kind: "node.started", nodeId: "ask" }),
      ev(60, { kind: "node.timed-out", nodeId: "ask", reason: "no answer within 1 min", port: "timeout" }),
      ev(60, { kind: "node.failed", nodeId: "ask", reason: "no answer within 1 min" }),
    ]

    expect(nodeStats(events, "ask")).toMatchObject({ status: "failed", visits: 1, timeMs: 60_000, reason: "no answer within 1 min" })
  })

  it("says a Node no visit reached is not reached", () => {
    expect(nodeStats(b.events, "pr")).toMatchObject({ status: "not reached", visits: 0, costUsd: 0 })
  })
})

describe("a Run that finished with a Node still open", () => {
  const open = [
    ev(0, { kind: "node.started", nodeId: "build" }),
    ev(0, { kind: "node.started", nodeId: "ask" }),
    ev(5, { kind: "node.waiting", nodeId: "ask", until: at(600) }),
    ...visit("lint", 10, 20, 0.1),
    ev(30, { kind: "run.finished", status: "stopped" }),
  ]

  it("marks a running Node stopped, with its time up to the end", () => {
    expect(nodeStats(open, "build")).toMatchObject({ status: "stopped", visits: 1, timeMs: 30_000 })
    expect(nodeVisits(open, "build").at(-1)!.status).toBe("stopped")
  })

  it("marks a waiting Node stopped", () => {
    expect(nodeStats(open, "ask").status).toBe("stopped")
    expect(nodeVisits(open, "ask").at(-1)!.status).toBe("stopped")
  })

  it("leaves a Node that finished before the end alone", () => {
    expect(nodeStats(open, "lint")).toMatchObject({ status: "finished", timeMs: 10_000 })
    expect(nodeVisits(open, "lint").at(-1)!.status).toBe("finished")
  })
})

describe("a Node an engine resumed after being cut off", () => {
  // The engine logs nothing when cut off, so the next engine's start follows the last with no end between.
  const resumed = [
    ev(0, { kind: "node.started", nodeId: "build" }),
    ev(100, { kind: "node.started", nodeId: "build" }),
    ev(160, { kind: "node.finished", nodeId: "build", costUsd: 1, output: "ok" }),
  ]

  it("counts one visit, timed from the start that finished", () => {
    expect(nodeStats(resumed, "build")).toMatchObject({ status: "finished", visits: 1, retries: 0, timeMs: 60_000 })
    expect(nodeVisits(resumed, "build")).toHaveLength(1)
  })
})

describe("a Node that took a port, then failed on its next visit", () => {
  const events = [
    ...visit("review", 0, 10, 0.5, "ok", "approved"),
    ev(20, { kind: "node.started", nodeId: "review" }),
    ev(30, { kind: "node.failed", nodeId: "review", reason: "out of tries" }),
  ]

  it("shows no port, as the last visit took none", () => {
    expect(nodeStats(events, "review")).toMatchObject({ status: "failed", visits: 2, port: undefined, reason: "out of tries" })
  })

  it("doesn't call the port different when only one Run's earlier visit took it", () => {
    const other = [ev(0, { kind: "node.started", nodeId: "review" }), ev(30, { kind: "node.failed", nodeId: "review", reason: "out of tries" })]
    const rows = compareRuns(run("x", 1, other), run("y", 1, events), { nodes: [{ id: "review" }] }, { nodes: [{ id: "review" }] })
    expect(rows[0]!.delta.portDiffers).toBe(false)
  })
})

describe("nodeVisits", () => {
  it("gives each visit its own status, output, reason and last message, a retry staying in its visit", () => {
    const events = [
      ev(0, { kind: "node.started", nodeId: "review" }),
      ev(1, { kind: "node.log", nodeId: "review", entry: { kind: "text", text: "Looking." } }),
      ev(2, { kind: "node.log", nodeId: "review", entry: { kind: "text", text: "Looks fine." } }),
      ev(3, { kind: "node.finished", nodeId: "review", costUsd: 1, output: { approved: true }, port: "yes" }),
      ev(4, { kind: "node.started", nodeId: "review" }),
      ev(5, { kind: "node.retrying", nodeId: "review", reason: "crashed" }),
      ev(6, { kind: "node.started", nodeId: "review" }),
      ev(7, { kind: "node.log", nodeId: "review", entry: { kind: "text", text: "Pages break." } }),
      ev(8, { kind: "node.failed", nodeId: "review", reason: "out of tries" }),
    ]

    expect(nodeVisits(events, "review")).toEqual([
      { status: "finished", output: { approved: true }, port: "yes", lastMessage: "Looks fine." },
      { status: "failed", reason: "out of tries", lastMessage: "Pages break." },
    ])
    expect(nodeVisits(events, "review")).toHaveLength(nodeStats(events, "review").visits)
    // Attempts count every start, as the attempts API does; a retry's attempts share their visit.
    expect([1, 2, 3, 4].map(n => visitOfAttempt(events, "review", n))).toEqual([1, 2, 2, undefined])
  })
})

describe("an End that records a failure", () => {
  const events = [
    ev(0, { kind: "node.started", nodeId: "stop" }),
    ev(1, { kind: "node.finished", nodeId: "stop", costUsd: 0, output: { outcome: "failed", reason: "review gave up" } }),
  ]

  it("counts as failed, with the End's reason, in the table and in its visit", () => {
    expect(nodeStats(events, "stop", "end")).toMatchObject({ status: "failed", reason: "review gave up", visits: 1 })
    expect(nodeVisits(events, "stop", "end")).toEqual([{ status: "failed", reason: "review gave up", output: { outcome: "failed", reason: "review gave up" } }])
  })

  it("still counts an End that succeeded as finished", () => {
    const ok = [events[0]!, ev(1, { kind: "node.finished", nodeId: "stop", costUsd: 0, output: { outcome: "succeeded" } })]
    expect(nodeStats(ok, "stop", "end").status).toBe("finished")
    expect(nodeVisits(ok, "stop", "end")[0]!.status).toBe("finished")
  })

  it("counts any other Node whose output says outcome: failed as finished", () => {
    expect(nodeStats(events, "stop", "agent")).toMatchObject({ status: "finished", reason: undefined })
    expect(nodeVisits(events, "stop", "script")[0]!.status).toBe("finished")
  })

  it("reads the End's type from the Flow when comparing", () => {
    const ends = { nodes: [{ id: "stop", type: "end" }] }
    const rows = compareRuns(run("x", 1, events), run("y", 1, events), ends, { nodes: [{ id: "stop", type: "agent" }] })
    expect(rows[0]!.a.status).toBe("failed")
    expect(rows[0]!.b.status).toBe("finished")
  })
})

describe("lineDiff on long outputs", () => {
  it("keeps the lines both share at either end, and marks a middle too long to align as removed then added", () => {
    const middle = (tag: string) => Array.from({ length: 3000 }, (_, i) => `${tag} ${i}`)
    const left = ["head", ...middle("old"), "tail"].join("\n")
    const right = ["head", ...middle("new"), "tail"].join("\n")
    const diff = lineDiff(left, right)

    expect(diff[0]).toEqual({ kind: "same", text: "head" })
    expect(diff.at(-1)).toEqual({ kind: "same", text: "tail" })
    expect(diff.filter(l => l.kind === "removed")).toHaveLength(3000)
    expect(diff.filter(l => l.kind === "added")).toHaveLength(3000)
    expect(diff[1]).toEqual({ kind: "removed", text: "old 0" })
  })
})

describe("compareRuns", () => {
  const rows = compareRuns(a, b, flow, flow)
  const row = (id: string) => rows.find(r => r.nodeId === id)!

  it("has one row per Node, in the first Run's path", () => {
    expect(rows.map(r => r.nodeId)).toEqual(["triage", "build", "review", "pr"])
    expect(row("review").label).toBe("Review")
  })

  it("marks a Node one Run reached and the other didn't", () => {
    expect(row("pr").delta.notReached).toBe("b")
  })

  it("marks extra visits and the cost difference", () => {
    expect(row("review").delta.extraVisits).toBe(3)
    expect(row("build").delta.costDeltaUsd).toBeCloseTo(1.5)
    expect(formatDelta(row("build").delta)).toContain("+$1.50")
    expect(formatDelta(row("review").delta)).toContain("3 more visits")
  })

  it("leaves Δ empty where nothing much differs", () => {
    expect(formatDelta(row("triage").delta)).toEqual([])
  })
})

describe("compareRuns where only the status differs", () => {
  it("says which Run failed, in words the Δ cell can show", () => {
    const lintFlow = { nodes: [{ id: "lint", label: "Lint" }] }
    const passed = run("x", 1, visit("lint", 0, 20, 0.1))
    const failed = run("y", 1, [ev(0, { kind: "node.started", nodeId: "lint" }), ev(20, { kind: "node.failed", nodeId: "lint", reason: "red", costUsd: 0.1 })])
    const [row] = compareRuns(passed, failed, lintFlow, lintFlow)

    expect(formatDelta(row!.delta)).toEqual(["failed in B"])
    expect(deltaTone(row!.delta)).toBe("bad")
    expect(formatDelta(compareRuns(failed, passed, lintFlow, lintFlow)[0]!.delta)).toEqual(["failed in A"])
  })
})

describe("compareRuns with a human Node", () => {
  it("shows one Run answered and the other timed out as another port, not a failure", () => {
    const askFlow = { nodes: [{ id: "ask", label: "Ask" }] }
    const answered = run("x", 1, [ev(0, { kind: "node.started", nodeId: "ask" }), ev(30, { kind: "node.finished", nodeId: "ask", costUsd: 0, output: { answer: "yes" }, port: "yes" })])
    const timedOut = run("y", 1, [ev(0, { kind: "node.started", nodeId: "ask" }), ev(60, { kind: "node.timed-out", nodeId: "ask", reason: "no answer within 1 min", port: "timeout" })])
    const [row] = compareRuns(answered, timedOut, askFlow, askFlow)

    expect(row!.delta).toMatchObject({ portDiffers: true, statusDiffers: false })
    expect(formatDelta(row!.delta)).toContain("other port")
    expect(deltaTone(row!.delta)).toBe("info")
  })
})

describe("versionsDiffer", () => {
  it("is true for two versions and false for one", () => {
    expect(versionsDiffer(a, b)).toBe(true)
    expect(versionsDiffer(a, { ...b, flowVersion: 17 })).toBe(false)
  })

  it("goes by the hash when both Runs have one", () => {
    expect(versionsDiffer({ ...a, flowHash: "a1b2c3aaaa" }, { ...a, flowHash: "d4e5f6bbbb" })).toBe(true)
    expect(versionsDiffer({ ...a, flowHash: "a1b2c3aaaa" }, { ...a, flowHash: "a1b2c3aaaa" })).toBe(false)
    // The hash leaves out the version number, so two versions can share one.
    expect(versionsDiffer({ ...a, flowHash: "a1b2c3aaaa" }, { ...b, flowHash: "a1b2c3aaaa" })).toBe(true)
    expect(versionsDiffer({ ...a, flowHash: "a1b2c3aaaa" }, b)).toBe(true)
  })

  it("labels by hash when the version numbers match", () => {
    expect(versionsLabel({ ...a, flowVersion: 1, flowHash: "a1b2c3aaaa" }, { ...a, flowVersion: 1, flowHash: "d4e5f6bbbb" })).toBe("v1 · a1b2c3 ≠ d4e5f6")
    expect(versionsLabel(a, b)).toBe("v17 ≠ v18")
  })

  it("links to the Flow's versions", () => {
    expect(versionsCompareHref("f", 17, 18)).toBe("#editor-f")
  })
})

describe("lineDiff", () => {
  it("marks lines kept, removed and added", () => {
    expect(lineDiff("one\ntwo\nthree", "one\n2\nthree")).toEqual([
      { kind: "same", text: "one" },
      { kind: "removed", text: "two" },
      { kind: "added", text: "2" },
      { kind: "same", text: "three" },
    ])
  })

  it("shows a non-text output as JSON", () => {
    expect(outputText({ approved: true })).toBe('{\n  "approved": true\n}')
    expect(outputText("plain")).toBe("plain")
  })
})

describe("withLiveEvents", () => {
  const fetched = () => run("a", 1, visit("build", 0, 10, 1), { status: "running", finishedAt: undefined })

  it("keeps the fetched Run while no live Event has come", () => {
    const r = fetched()
    expect(withLiveEvents(r, [])).toBe(r)
  })

  it("takes the live Events, and the status and end from run.finished", () => {
    const f = fetched()
    const live = [...f.events, ...visit("pr", 10, 20, 0.5), ev(21, { kind: "run.finished", status: "succeeded" })]
    const r = withLiveEvents(f, live)
    expect(r.events.map(e => e.seq)).toEqual(live.map(e => e.seq))
    expect(r.status).toBe("succeeded")
    expect(r.finishedAt).toBe(at(21))
  })

  it("counts an Event the fetch and the socket both hold once", () => {
    const r = fetched()
    const more = visit("pr", 10, 20, 0.5)
    const merged = withLiveEvents(r, [...r.events.map(e => ({ ...e })), ...more])
    expect(merged.events.map(e => e.seq)).toEqual([...r.events, ...more].map(e => e.seq))
    expect(nodeStats(merged.events, "build")).toMatchObject({ visits: 1, costUsd: 1 })
  })

  it("keeps the fetched Events the socket's replay hasn't sent yet", () => {
    const r = fetched()
    expect(withLiveEvents(r, r.events.slice(0, 1)).events.map(e => e.seq)).toEqual(r.events.map(e => e.seq))
  })

  it("waits when the live Run waits on a person, and runs again once it is answered", () => {
    const f = fetched()
    const asked = [...f.events, ev(11, { kind: "node.started", nodeId: "ask" }), ev(12, { kind: "run.waiting" })]
    expect(withLiveEvents(f, asked).status).toBe("waiting")

    const answered = [...asked, ev(20, { kind: "node.finished", nodeId: "ask", output: "yes" }), ev(21, { kind: "node.started", nodeId: "pr" })]
    expect(withLiveEvents({ ...f, status: "waiting" }, answered).status).toBe("running")
  })

  it("keeps the fetched status while the live Run goes on", () => {
    const f = fetched()
    const live = [...f.events, ev(11, { kind: "node.started", nodeId: "pr" })]
    expect(withLiveEvents(f, live).status).toBe("running")
  })
})
