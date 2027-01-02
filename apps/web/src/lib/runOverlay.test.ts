import type { Edge } from "@xyflow/react"
import { describe, expect, it } from "vitest"
import type { RunEventView } from "./runLog.ts"
import { TAKEN_ARROW, type CanvasNode } from "./toFlow.ts"
import type { Flow } from "@fl0/graph"
import { applyEvent, emptyOverlay, isLive, overlayAfterRetries, overlayOf, progressText, runDurationMs, withRun } from "./runOverlay.ts"

let seq = 0
const ev = (e: Record<string, unknown>, at = "2026-12-17T10:00:00.000Z") => ({ runId: "r1", seq: seq++, at, ...e }) as RunEventView

describe("applyEvent", () => {
  it("counts a subflow's child Runs from its log, in item order, and starts over when the Node runs again", () => {
    const child = (index: number, runId: string, status: string) => ev({ kind: "node.log", nodeId: "each", entry: { kind: "child", index, total: 3, runId, status } })
    const going = overlayOf("r1", [
      ev({ kind: "node.started", nodeId: "each" }),
      child(1, "c2", "running"), child(0, "c1", "running"), child(1, "c2", "failed"), child(0, "c1", "succeeded"), child(2, "c3", "running"),
    ])

    const progress = going.nodes.each!.progress!
    expect(progress).toEqual({ done: 2, total: 3, failed: 1, children: [
      { index: 0, runId: "c1", status: "succeeded" }, { index: 1, runId: "c2", status: "failed" }, { index: 2, runId: "c3", status: "running" },
    ] })
    expect(progressText(progress)).toBe("2/3 · 1 failed")
    expect(progressText({ ...progress, failed: 0 })).toBe("2/3")
    expect(applyEvent(going, ev({ kind: "node.finished", nodeId: "each", costUsd: 0 })).nodes.each!.progress).toEqual(progress)
    expect(applyEvent(going, ev({ kind: "node.started", nodeId: "each" })).nodes.each!.progress).toBeUndefined()
  })

  it("shows a Node waiting for an agent slot as queued, naming the Runs that hold them, then running once it starts", () => {
    const holders = [{ runId: "r2", flowId: "merge", nodeId: "review" }]
    const queued = overlayOf("r1", [ev({ kind: "node.queued", nodeId: "a", provider: "claude", holders })])

    expect(queued).toMatchObject({ status: "running", nodes: { a: { status: { kind: "queued", holders } } }, steps: [] })
    expect(applyEvent(queued, ev({ kind: "node.started", nodeId: "a" }))).toMatchObject({ status: "running", nodes: { a: { status: { kind: "running" }, passes: 1 } }, steps: [{ nodeId: "a" }] })
    expect(applyEvent(queued, ev({ kind: "run.finished", status: "stopped" })).nodes.a!.status).toEqual({ kind: "stopped" })
  })

  it("shows a retried Run going again after the run.finished from before its retry, then as it ends", () => {
    const failed = overlayOf("r1", [
      ev({ kind: "node.started", nodeId: "b" }), ev({ kind: "node.failed", nodeId: "b", reason: "broke" }),
      ev({ kind: "run.finished", status: "failed" }, "2026-12-17T10:01:00.000Z"),
    ])
    const retried = applyEvent(failed, ev({ kind: "run.retried", from: "b", by: "alex" }))

    expect(retried).toMatchObject({ status: "running", finishedAt: undefined })
    expect(isLive(retried)).toBe(true)
    const again = [ev({ kind: "node.started", nodeId: "b" }), ev({ kind: "node.finished", nodeId: "b", costUsd: 0 }), ev({ kind: "run.finished", status: "succeeded" })].reduce(applyEvent, retried)
    expect(again).toMatchObject({ status: "succeeded", nodes: { b: { status: { kind: "finished" } } } })
  })

  it("marks a node running then finished, and counts the edge it took", () => {
    const o = overlayOf("r1", [
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.finished", nodeId: "a", costUsd: 0.5 }),
      ev({ kind: "edge.taken", edgeId: "a-b", traversal: 1 }),
      ev({ kind: "node.started", nodeId: "b" }),
    ])

    expect(o.nodes.a).toEqual({ status: { kind: "finished" }, passes: 1 })
    expect(o.nodes.b).toEqual({ status: { kind: "running" }, passes: 1 })
    expect(o.edges).toEqual({ "a-b": 1 })
    expect(o.steps).toEqual([{ nodeId: "a", status: { kind: "finished" } }, { nodeId: "b", status: { kind: "running" } }])
  })

  it("counts a loop's passes and traversals", () => {
    const o = overlayOf("r1", [
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.finished", nodeId: "a", costUsd: 0 }),
      ev({ kind: "edge.taken", edgeId: "a-a", traversal: 1 }),
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.finished", nodeId: "a", costUsd: 0 }),
      ev({ kind: "edge.taken", edgeId: "a-a", traversal: 2 }),
    ])

    expect(o.nodes.a?.passes).toBe(2)
    expect(o.edges["a-a"]).toBe(2)
    expect(o.steps).toHaveLength(2)
  })

  it("keeps a failure's reason, and goes back to running once a wait is answered", () => {
    const failed = overlayOf("r1", [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.failed", nodeId: "a", reason: "boom" })])
    expect(failed.nodes.a?.status).toEqual({ kind: "failed", reason: "boom" })

    const waited = overlayOf("r1", [ev({ kind: "node.started", nodeId: "h" }), ev({ kind: "node.waiting", nodeId: "h", until: "2026-12-18T00:00:00.000Z" })])
    expect(waited.nodes.h?.status).toEqual({ kind: "waiting", until: "2026-12-18T00:00:00.000Z" })
    expect(waited.steps.at(-1)?.status.kind).toBe("waiting")
    expect(applyEvent(waited, ev({ kind: "node.answered", nodeId: "h" })).nodes.h?.status).toEqual({ kind: "running" })
  })

  it("marks a wait nobody answered as timed out, with its reason", () => {
    const o = overlayOf("r1", [
      ev({ kind: "node.started", nodeId: "h" }),
      ev({ kind: "node.waiting", nodeId: "h", until: "2026-12-18T00:00:00.000Z" }),
      ev({ kind: "node.timed-out", nodeId: "h", reason: "no answer in time", port: "timeout" }),
      ev({ kind: "edge.taken", edgeId: "h-timeout", traversal: 1 }),
    ])

    expect(o.nodes.h).toEqual({ status: { kind: "timed-out", reason: "no answer in time" }, passes: 1 })
    expect(o.steps).toEqual([{ nodeId: "h", status: { kind: "timed-out", reason: "no answer in time" } }])
    expect(o.edges["h-timeout"]).toBe(1)
  })

  it("shows a retried attempt as failed and counts it as an attempt, not a pass", () => {
    const o = overlayOf("r1", [
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.retrying", nodeId: "a", reason: "rate limited", costUsd: 0.1 }),
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.finished", nodeId: "a", costUsd: 0.2 }),
    ])

    expect(o.nodes.a).toEqual({ status: { kind: "finished" }, passes: 1 })
    expect(o.steps).toEqual([
      { nodeId: "a", status: { kind: "failed", reason: "rate limited" } },
      { nodeId: "a", status: { kind: "finished" } },
    ])
  })

  it("keeps a Node running while it waits to retry", () => {
    const o = overlayOf("r1", [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.retrying", nodeId: "a", reason: "x" })])
    expect(o.nodes.a?.status).toEqual({ kind: "running" })
  })

  it("still counts a loop's pass after a retry", () => {
    const o = overlayOf("r1", [
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.retrying", nodeId: "a", reason: "x" }),
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.finished", nodeId: "a", costUsd: 0 }),
      ev({ kind: "node.started", nodeId: "a" }),
    ])
    expect(o.nodes.a?.passes).toBe(2)
  })

  it("pauses a Node that met a usage limit until its reset, on the same pass, and the Run with it", () => {
    const until = "2026-12-17T14:30:00.000Z"
    const paused = overlayOf("r1", [
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.retrying", nodeId: "a", reason: "limit hit", until }),
      ev({ kind: "run.waiting", nodeIds: ["a"], until }),
    ])
    expect(paused).toMatchObject({ status: "waiting", pausedUntil: until, nodes: { a: { status: { kind: "paused", until }, passes: 1 } } })

    const on = [ev({ kind: "run.resumed" }), ev({ kind: "node.started", nodeId: "a" })].reduce(applyEvent, paused)
    expect(on).toMatchObject({ status: "running", nodes: { a: { status: { kind: "running" }, passes: 1 } } })
    expect(on.pausedUntil).toBeUndefined()

    const stopped = applyEvent(paused, ev({ kind: "run.finished", status: "stopped" }))
    expect(stopped.nodes.a?.status.kind).toBe("stopped")
    expect(stopped.pausedUntil).toBeUndefined()
  })

  it("keeps the Run running while one branch waits and another works, until run.waiting", () => {
    const o = overlayOf("r1", [
      ev({ kind: "node.started", nodeId: "ask" }),
      ev({ kind: "node.started", nodeId: "build" }),
      ev({ kind: "node.waiting", nodeId: "ask", until: "2026-12-18T00:00:00.000Z" }),
    ])
    expect(o.status).toBe("running")

    const built = applyEvent(o, ev({ kind: "node.finished", nodeId: "build", costUsd: 0 }))
    expect(built.status).toBe("running")

    const waiting = applyEvent(built, ev({ kind: "run.waiting", nodeIds: ["ask"] }))
    expect(waiting.status).toBe("waiting")
    expect(applyEvent(waiting, ev({ kind: "node.finished", nodeId: "x", costUsd: 0 })).status).toBe("waiting")
    expect(applyEvent(waiting, ev({ kind: "node.answered", nodeId: "ask" })).status).toBe("running")
    expect(applyEvent(waiting, ev({ kind: "node.timed-out", nodeId: "ask", reason: "late" })).status).toBe("running")
  })

  it("adds up the cost of finished, failed and retried attempts", () => {
    const o = overlayOf("r1", [
      ev({ kind: "node.finished", nodeId: "a", costUsd: 0.25 }),
      ev({ kind: "node.retrying", nodeId: "b", costUsd: 0.5 }),
      ev({ kind: "node.failed", nodeId: "b", reason: "x", costUsd: 0.125 }),
      ev({ kind: "node.failed", nodeId: "c", reason: "x" }),
    ])

    expect(o.costUsd).toBe(0.875)
  })

  it("takes the Run's status and times from run.started and run.finished", () => {
    const start = overlayOf("r1", [ev({ kind: "run.started" }, "2026-12-17T10:00:00.000Z"), ev({ kind: "run.waiting", nodeIds: ["h"] })])
    expect(start.status).toBe("waiting")
    expect(start.startedAt).toBe("2026-12-17T10:00:00.000Z")

    const done = applyEvent(start, ev({ kind: "run.finished", status: "succeeded" }, "2026-12-17T10:01:30.000Z"))
    expect(done.status).toBe("succeeded")
    expect(runDurationMs(done, Date.parse("2026-12-17T11:00:00.000Z"))).toBe(90_000)
    expect(runDurationMs(start, Date.parse("2026-12-17T10:00:05.000Z"))).toBe(5_000)
  })

  it("settles the Nodes a finished Run left waiting or running", () => {
    const open = overlayOf("r1", [
      ev({ kind: "run.started" }),
      ev({ kind: "node.started", nodeId: "done" }),
      ev({ kind: "node.finished", nodeId: "done", costUsd: 0 }),
      ev({ kind: "node.started", nodeId: "tests" }),
      ev({ kind: "node.failed", nodeId: "tests", reason: "tests red" }),
      ev({ kind: "node.started", nodeId: "nudge" }),
      ev({ kind: "node.waiting", nodeId: "nudge", until: "2026-12-18T00:00:00.000Z" }),
      ev({ kind: "node.timed-out", nodeId: "nudge", reason: "no answer" }),
      ev({ kind: "node.started", nodeId: "build" }),
      ev({ kind: "node.finished", nodeId: "build", costUsd: 0 }),
      ev({ kind: "node.started", nodeId: "build" }),
      ev({ kind: "node.started", nodeId: "approve" }),
      ev({ kind: "node.waiting", nodeId: "approve", until: "2026-12-18T00:00:00.000Z" }),
    ])
    const o = applyEvent(open, ev({ kind: "run.finished", status: "failed" }, "2026-12-17T10:05:00.000Z"))

    expect(o.nodes.approve).toEqual({ status: { kind: "stopped" }, passes: 1 })
    expect(o.nodes.build).toEqual({ status: { kind: "stopped" }, passes: 2 })
    expect(o.nodes.done).toEqual({ status: { kind: "finished" }, passes: 1 })
    expect(o.nodes.tests).toEqual({ status: { kind: "failed", reason: "tests red" }, passes: 1 })
    expect(o.nodes.nudge).toEqual({ status: { kind: "timed-out", reason: "no answer" }, passes: 1 })
    expect(o.steps).toEqual([
      { nodeId: "done", status: { kind: "finished" } },
      { nodeId: "tests", status: { kind: "failed", reason: "tests red" } },
      { nodeId: "nudge", status: { kind: "timed-out", reason: "no answer" } },
      { nodeId: "build", status: { kind: "finished" } },
      { nodeId: "build", status: { kind: "stopped" } },
      { nodeId: "approve", status: { kind: "stopped" } },
    ])
    expect(o.status).toBe("failed")
    expect(o.finishedAt).toBe("2026-12-17T10:05:00.000Z")
    expect(isLive(o)).toBe(false)
    expect(open.nodes.approve?.status.kind).toBe("waiting")
    expect(open.steps.at(-1)?.status.kind).toBe("waiting")
  })

  it("leaves a retried attempt's failed step alone when the Run ends before the retry", () => {
    const o = overlayOf("r1", [
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.retrying", nodeId: "a", reason: "rate limited" }),
      ev({ kind: "run.finished", status: "stopped" }),
    ])

    expect(o.nodes.a).toEqual({ status: { kind: "stopped" }, passes: 1 })
    expect(o.steps).toEqual([{ nodeId: "a", status: { kind: "failed", reason: "rate limited" } }])
  })

  it("leaves the overlay it was given alone", () => {
    const o = emptyOverlay("r1")
    applyEvent(o, ev({ kind: "node.started", nodeId: "a" }))
    expect(o.nodes).toEqual({})
  })
})

describe("withRun", () => {
  const nodes = [{ id: "a", type: "step", position: { x: 0, y: 0 }, data: { node: { id: "a" }, invalid: false } }] as unknown as CanvasNode[]
  const edges: Edge[] = [{ id: "a-a", source: "a", target: "a", label: "max 3", className: "edge-timeout" }, { id: "x", source: "a", target: "b" }]

  it("puts each node's state on it and lights taken edges with their count", () => {
    const o = overlayOf("r1", [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "edge.taken", edgeId: "a-a", traversal: 2 })])
    const view = withRun({ nodes, edges }, o)

    expect((view.nodes[0]!.data as { run?: unknown }).run).toEqual({ status: { kind: "running" }, passes: 1 })
    expect(view.edges[0]).toMatchObject({ label: "max 3 · ×2", className: "edge-timeout edge-taken", markerEnd: TAKEN_ARROW })
    expect(view.edges[0]!.animated ?? false).toBe(false)
    // Its dots stay in place, so only where the Run went moves.
    expect(view.edges[1]).toEqual({ ...edges[1], data: { still: true } })
  })

  it("stops a finished Run's edges moving", () => {
    const o = overlayOf("r1", [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "edge.taken", edgeId: "a-a", traversal: 1 }), ev({ kind: "run.finished", status: "failed" })])
    expect(withRun({ nodes, edges }, o).edges[0]).toMatchObject({ label: "max 3", className: "edge-timeout edge-taken", markerEnd: TAKEN_ARROW })
    expect(withRun({ nodes, edges }, o).edges[0]!.animated ?? false).toBe(false)
  })

  it("counts a taken edge whose port-name label was dropped, and joins the count to any other label", () => {
    const plain: Edge[] = [{ id: "p", source: "a", target: "b" }, { id: "r", source: "a", target: "b", label: "retry" }]
    const o = overlayOf("r1", [ev({ kind: "edge.taken", edgeId: "p", traversal: 2 }), ev({ kind: "edge.taken", edgeId: "r", traversal: 2 })])
    const view = withRun({ nodes, edges: plain }, o)

    expect(view.edges.map(e => e.label)).toEqual(["×2", "retry · ×2"])
  })

  it("counts a taken edge only above once, so the happy path carries no ×1", () => {
    const o = overlayOf("r1", [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "edge.taken", edgeId: "x", traversal: 1 })])
    const taken = withRun({ nodes, edges }, o).edges[1]!

    expect(taken.label).toBeUndefined()
    expect(taken).toMatchObject({ className: "edge-taken", markerEnd: TAKEN_ARROW })
  })

  describe("the run's failure edge", () => {
    const failure: Edge = { id: "run-a", source: "run", target: "a", className: "edge-failure" }
    const marker = { id: "run", type: "run", position: { x: 0, y: 0 }, data: {} } as CanvasNode
    const view = { nodes: [...nodes, marker], edges: [...edges, failure] }

    it("is hidden on a Run that didn't take it, and its marker stays", () => {
      const on = withRun(view, overlayOf("r1", [ev({ kind: "node.started", nodeId: "a" })]))

      expect(on.edges[2]).toMatchObject({ id: "run-a", hidden: true })
      expect(on.nodes[1]).toBe(marker)
      expect(on.edges[1]!.hidden ?? false).toBe(false)
    })

    it("is drawn and lit on a Run that took it", () => {
      const on = withRun(view, overlayOf("r1", [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "edge.taken", edgeId: "run-a", traversal: 1 })]))

      expect(on.edges[2]!.hidden ?? false).toBe(false)
      expect(on.edges[2]).toMatchObject({ className: "edge-failure edge-taken", markerEnd: TAKEN_ARROW })
    })

    it("is always drawn without a Run, as in the editor", () => {
      expect(withRun(view, undefined).edges[2]).toBe(failure)
    })
  })

  it("marks the step Nodes the Run never reached, and the Edges that touch them, but not the run marker", () => {
    const more = [
      ...nodes,
      { id: "b", type: "step", position: { x: 0, y: 0 }, className: "picked", data: { node: { id: "b" }, invalid: false } },
      { id: "marker", type: "run", position: { x: 0, y: 0 }, data: {} },
    ] as unknown as CanvasNode[]
    const o = overlayOf("r1", [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "edge.taken", edgeId: "a-a", traversal: 1 })])
    const view = withRun({ nodes: more, edges }, o)

    expect(view.nodes[0]!.className).toBeUndefined()
    expect((view.nodes[0]!.data as { untouched?: boolean }).untouched).toBeUndefined()
    expect(view.nodes[1]).toMatchObject({ className: "picked run-untouched", data: { untouched: true } })
    expect(view.nodes[2]).toBe(more[2])
    expect(view.edges[0]!.className).toBe("edge-timeout edge-taken")
    expect(view.edges[1]!.className).toBe("run-untouched")
  })

  it("leaves the canvas untouched without a Run", () => {
    const view = { nodes, edges }
    expect(withRun(view, undefined)).toBe(view)
  })
})

describe("overlayAfterRetries", () => {
  const flow = {
    nodes: [{ id: "t", type: "trigger" }, { id: "a", type: "script" }, { id: "b", type: "agent" }, { id: "c", type: "agent" }, { id: "notify", type: "script" }],
    edges: [
      { id: "t-a", from: { node: "t", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } },
      { id: "err", from: { node: "run", port: "failure" }, to: { node: "notify", port: "in" } },
    ],
  } as unknown as Flow

  it("clears the Nodes and Edges a retry from an earlier Node set aside, and keeps those before it finished", () => {
    const events = [
      ev({ kind: "node.started", nodeId: "t" }), ev({ kind: "node.finished", nodeId: "t", costUsd: 0 }), ev({ kind: "edge.taken", edgeId: "t-a", traversal: 1 }),
      ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.finished", nodeId: "a", costUsd: 1 }), ev({ kind: "edge.taken", edgeId: "a-b", traversal: 1 }),
      ev({ kind: "node.started", nodeId: "b" }), ev({ kind: "node.finished", nodeId: "b", costUsd: 2 }), ev({ kind: "edge.taken", edgeId: "b-c", traversal: 1 }),
      ev({ kind: "node.started", nodeId: "c" }), ev({ kind: "node.failed", nodeId: "c", reason: "broke", costUsd: 3 }),
      ev({ kind: "run.failed-over", reason: "c: broke" }), ev({ kind: "edge.taken", edgeId: "err", traversal: 1 }),
      ev({ kind: "node.started", nodeId: "notify" }), ev({ kind: "node.finished", nodeId: "notify", costUsd: 0 }),
      ev({ kind: "run.finished", status: "failed" }),
      ev({ kind: "run.retried", from: "b", by: "alex" }),
    ]
    const o = overlayAfterRetries(overlayOf("r1", events), events, flow)

    expect(o.status).toBe("running")
    expect(o.nodes.t?.status).toEqual({ kind: "finished" })
    expect(o.nodes.a?.status).toEqual({ kind: "finished" })
    expect(o.nodes.b).toBeUndefined()
    expect(o.nodes.c).toBeUndefined()
    expect(o.nodes.notify).toBeUndefined()
    expect(o.edges).toEqual({ "t-a": 1, "a-b": 1 })
    expect(o.costUsd).toBe(6)
  })

  it("is the plain overlay for a Run never retried", () => {
    const events = [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.finished", nodeId: "a", costUsd: 1 })]

    const streamed = overlayOf("r1", events)

    expect(overlayAfterRetries(streamed, events, flow)).toBe(streamed)
  })
})
