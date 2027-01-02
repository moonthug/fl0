import { describe, expect, it } from "vitest"
import { Flow } from "@fl0/graph"
import ticketToPr from "../../../../flows/fl0-ticket-to-pr.json"
import { LOOP_DROP } from "../edges/loopPath.ts"
import { runPath, type RunRoute } from "../edges/runPath.ts"
import { emptyFlow } from "./draft.ts"
import { estimatedSize } from "./layout.ts"
import { rise } from "../nodes/shapes.ts"
import { ARROW, noteIdOf, SELECTED_ARROW, TAKEN_ARROW, toFlow } from "./toFlow.ts"
import { typeColor } from "./minimap.ts"

const flow: Flow = {
  ...emptyFlow(),
  nodes: [
    { id: "a", type: "script", label: "A", cmd: ["true"], x: 0, y: 0 },
    { id: "b", type: "script", label: "B", cmd: ["true"], x: 300, y: 0 },
  ] as Flow["nodes"],
  edges: [
    { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } },
    { id: "b-b", from: { node: "b", port: "out" }, to: { node: "b", port: "in" }, label: "again", maxTraversals: 1 },
  ],
}

describe("toFlow", () => {
  it("keeps a limited edge still, as only its label says it is limited", () => {
    for (const edge of toFlow(flow).edges) expect(edge.animated ?? false).toBe(false)
  })

  it("restates the canvas's tokens for arrowheads, which take a colour and not a class", () => {
    expect(ARROW.color).toBe("#5a5a64")
    // React Flow's closed arrow fills a quarter of its marker, so 32 draws an 8px head.
    expect(ARROW).toMatchObject({ width: 32, height: 32, markerUnits: "userSpaceOnUse" })
    expect(TAKEN_ARROW).toEqual({ ...ARROW, color: "#c3c7ff" })
    expect(SELECTED_ARROW).toEqual({ ...ARROW, color: "#ececf1" })
    expect(toFlow(flow).edges[0]!.markerEnd).toBe(ARROW)
  })

  it("draws a self-loop as a loop edge, and others as smoothstep", () => {
    const types = Object.fromEntries(toFlow(flow).edges.map(e => [e.id, e.type]))

    expect(types).toEqual({ "a-b": "smoothstep", "b-b": "loop" })
  })

  it("rounds a smoothstep edge's corners at 10px; loop and bend edges round their own", () => {
    const bent = { ...flow, edges: [...flow.edges, { id: "bent", from: { node: "a", port: "out" }, to: { node: "b", port: "in" }, points: [{ x: 150, y: 80 }] }] }
    const edges = Object.fromEntries(toFlow(bent).edges.map(e => [e.id, e as { pathOptions?: unknown }]))

    expect(edges["a-b"]!.pathOptions).toEqual({ borderRadius: 10 })
    expect(edges["b-b"]).not.toHaveProperty("pathOptions")
    expect(edges["bent"]).not.toHaveProperty("pathOptions")
  })

  it("draws an edge with points as a bend edge carrying them", () => {
    const points = [{ x: 150, y: 100 }]
    const bent = { ...flow, edges: [{ ...flow.edges[0]!, points }, { ...flow.edges[1]!, points }] }
    const edges = toFlow(bent).edges

    expect(edges.map(e => [e.type, e.data])).toEqual([["bend", { points }], ["bend", { points, limit: 1, kind: "out" }]])
  })

  it("draws an edge with no points, or an empty list, as before", () => {
    const empty = { ...flow, edges: flow.edges.map(e => ({ ...e, points: [] })) }

    expect(toFlow(empty).edges).toEqual(toFlow(flow).edges)
    expect(toFlow(flow).edges.map(e => e.data)).toEqual([undefined, { limit: 1, kind: "out" }])
  })

  it("labels a self-loop with its label alone, and carries its limit in data for the chip", () => {
    const edge = toFlow(flow).edges.find(e => e.id === "b-b")

    expect(edge?.label).toBe("again")
    expect(edge?.data).toMatchObject({ limit: 1 })
  })

  it("leaves off a label that only repeats its port's name, whatever its case", () => {
    const gated: Flow = {
      ...flow,
      nodes: [...flow.nodes, { id: "g", type: "gate", label: "G", cmd: ["true"], x: 0, y: 200 }] as Flow["nodes"],
      edges: [
        { id: "g-a", from: { node: "g", port: "fail" }, to: { node: "a", port: "in" }, label: "Fail", maxTraversals: 3 },
        { id: "g-b", from: { node: "g", port: "pass" }, to: { node: "b", port: "in" }, label: "retry" },
        { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" }, label: "out" },
      ],
    }
    const labels = Object.fromEntries(toFlow(gated).edges.map(e => [e.id, e.label]))

    expect(labels).toEqual({ "g-a": undefined, "g-b": "retry", "a-b": undefined })
    // So the gate moves its fail name clear of the limit's chip.
    const gate = toFlow(gated).nodes.find(n => n.id === "g")!
    expect(gate.type === "step" && gate.data.limited).toEqual(["fail"])
    expect(toFlow(gated).nodes.find(n => n.id === "a")!.data).not.toHaveProperty("limited")
    expect(toFlow(gated).edges[0]!.data).toMatchObject({ limit: 3, kind: "branch" })
  })
})

describe("toFlow with issues", () => {
  const invalid = { nodes: new Set(["a"]), edges: new Set(["a-b"]) }

  it("flags an invalid node", () => {
    const nodes = Object.fromEntries(toFlow(flow, invalid).nodes.flatMap(n => (n.type === "step" ? [[n.id, n.data.invalid]] : [])))

    expect(nodes).toEqual({ a: true, b: false })
  })

  it("draws an invalid edge in the error colour", () => {
    const edges = toFlow(flow, invalid).edges
    const bad = edges.find(e => e.id === "a-b")!
    const good = edges.find(e => e.id === "b-b")!

    expect(bad.className).toBe("edge-invalid")
    expect(bad.markerEnd).toMatchObject({ color: "#ff6b4e" })
    expect(good.className).toBeUndefined()
    // The edge stroke, so the head matches its line.
    expect(good.markerEnd).toMatchObject({ color: "#5a5a64" })
  })
})

describe("toFlow on a decision", () => {
  const decision = (ask: { x: number; y: number }): Flow => ({
    ...emptyFlow(),
    nodes: [
      { id: "fix", type: "script", label: "Fix", cmd: ["true"], x: -300, y: 0 },
      { id: "clear", type: "decision", label: "Clear?", mode: "expr", expr: "true", x: 0, y: 0 },
      { id: "build", type: "script", label: "Build", cmd: ["true"], x: 300, y: 0 },
      { id: "ask", type: "script", label: "Ask", cmd: ["true"], ...ask },
    ] as Flow["nodes"],
    edges: [
      { id: "fix-clear", from: { node: "fix", port: "out" }, to: { node: "clear", port: "in" } },
      { id: "clear-yes", from: { node: "clear", port: "yes" }, to: { node: "build", port: "in" }, label: "yes" },
      { id: "clear-no", from: { node: "clear", port: "no" }, to: { node: "ask", port: "in" }, label: "no" },
    ],
  })
  const edge = (f: Flow, id: string) => toFlow(f).edges.find(e => e.id === id)!

  it("sends yes out of the yes port", () => {
    expect(edge(decision({ x: 300, y: 300 }), "clear-yes").sourceHandle).toBe("yes")
  })

  it("sends no out of the bottom when its target is below", () => {
    expect(edge(decision({ x: 300, y: 300 }), "clear-no").sourceHandle).toBe("no")
  })

  it("sends no out of the top once its target moves above", () => {
    expect(edge(decision({ x: 300, y: -300 }), "clear-no").sourceHandle).toBe("no-top")
  })

  it("compares centres using the sizes it is given", () => {
    // Ask's top is below Clear's, but a short Ask's centre is above a tall Clear's.
    const f = decision({ x: 300, y: 60 })
    const sizeOf = (n: Flow["nodes"][number]) => (n.id === "clear" ? { width: 200, height: 200 } : { width: 100, height: 20 })
    expect(toFlow(f, undefined, sizeOf).edges.find(e => e.id === "clear-no")!.sourceHandle).toBe("no-top")
  })

  it("keeps a no edge that runs back on the loop routing, leaving from the no port", () => {
    const e = edge(decision({ x: -600, y: 0 }), "clear-no")

    expect(e).toMatchObject({ sourceHandle: "no", targetHandle: "in", type: "smoothstep" })
  })

  it("treats a no target in the decision's column as above or below, not a loop, though snapping nudged it left", () => {
    const above = edge(decision({ x: -4, y: -300 }), "clear-no")
    const below = edge(decision({ x: -4, y: 300 }), "clear-no")

    expect(above).toMatchObject({ sourceHandle: "no-top" })
    expect(above.targetHandle).toBe("in")
    expect(below).toMatchObject({ sourceHandle: "no" })
    expect(below.targetHandle).toBe("in")
  })

  it("keeps a bent no edge on the no port its target faces", () => {
    const f = decision({ x: 300, y: -300 })
    const bent = { ...f, edges: f.edges.map(e => (e.id === "clear-no" ? { ...e, points: [{ x: 100, y: -200 }] } : e)) }

    expect(edge(bent, "clear-no")).toMatchObject({ type: "bend", sourceHandle: "no-top" })
  })

  it("sends other nodes' edges out of their default port", () => {
    expect(edge(decision({ x: 300, y: 300 }), "fix-clear")).toMatchObject({ sourceHandle: "out", targetHandle: "in" })
  })
})

describe("toFlow with the run's error edge", () => {
  const trigger = { id: "t", type: "trigger", label: "T", source: "manual", x: 40, y: 20 } as Flow["nodes"][number]
  const failing: Flow = {
    ...flow,
    nodes: [...flow.nodes, trigger],
    edges: [...flow.edges, { id: "run-b", from: { node: "run", port: "error" }, to: { node: "b", port: "in" } }],
  }
  const markerOf = (f: Flow) => toFlow(f).nodes.find(n => n.id === "run")!

  it("draws the error edge dashed in the error colour", () => {
    const edge = toFlow(failing).edges.find(e => e.id === "run-b")!

    expect(edge.className).toBe("edge-failure")
    expect(edge.markerEnd).toMatchObject({ color: "#ff6b4e" })
    expect(toFlow(failing).edges.find(e => e.id === "a-b")!.className).toBeUndefined()
  })

  it("draws the run's failure edge from a fixed run marker under the trigger, into its target's left", () => {
    const { nodes, edges } = toFlow(failing)
    const marker = nodes.find(n => n.id === "run")!

    expect(marker).toMatchObject({ type: "run", draggable: false, selectable: false, deletable: false })
    // Left edges aligned, 32px under the trigger's bottom.
    expect(marker.position).toEqual({ x: 40, y: 20 - rise(trigger) + estimatedSize(trigger).height + 32 })
    expect(edges.find(e => e.id === "run-b")).toMatchObject({ source: "run", target: "b", targetHandle: "in", className: "edge-failure" })
    expect(edges.find(e => e.id === "run-b")).not.toHaveProperty("sourceHandle")
  })

  it("routes the run's failure edge under the Nodes it passes, not straight across them from the marker", () => {
    const edge = toFlow(failing).edges.find(e => e.id === "run-b")!
    const lowest = Math.max(...failing.nodes.map(n => n.y + estimatedSize(n).height))

    expect(edge.type).toBe("run")
    expect((edge.data as { route: { below: number } }).route.below).toBeGreaterThan(lowest)
    expect(edge).not.toHaveProperty("pathOptions")
  })

  it("brings the failure edge up left of its target, clear of a Node under it", () => {
    const under = { ...flow.nodes[1]!, id: "under", y: 300 }
    const edge = toFlow({ ...failing, nodes: [...failing.nodes, under] }).edges.find(e => e.id === "run-b")!

    expect((edge.data as { route: { inX: number } }).route.inX).toBeLessThan(300)
  })

  it("docks the run marker under the leftmost of several triggers", () => {
    const left = { ...trigger, id: "t2", x: -200, y: 300 }

    expect(markerOf({ ...failing, nodes: [...failing.nodes, left] }).position).toEqual({ x: -200, y: 300 - rise(left) + estimatedSize(left).height + 32 })
  })

  it("docks under the lower of two triggers stacked at the same x, and its failure edge crosses neither", () => {
    const upper = { ...trigger, id: "t1", x: -300, y: 0 }
    const lower = { ...trigger, id: "t2", x: -300, y: estimatedSize(trigger).height + 70 }
    const stacked: Flow = { ...failing, nodes: [upper, ...failing.nodes, lower] }
    const { nodes, edges } = toFlow(stacked)
    const marker = nodes.find(n => n.id === "run")!
    const b = stacked.nodes.find(n => n.id === "b")!
    const { path } = runPath(
      { x: marker.position.x + 80, y: marker.position.y + 10 },
      { x: b.x, y: b.y + estimatedSize(b).height / 2 },
      (edges.find(e => e.id === "run-b")!.data as { route: RunRoute }).route,
      0,
    )
    const points = [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => ({ x: Number(m[1]), y: Number(m[2]) }))
    const crosses = (n: Flow["nodes"][number]) => {
      const { width, height } = estimatedSize(n)
      return points.slice(1).some((p, i) => {
        const a = points[i]!
        return Math.max(a.x, p.x) > n.x && Math.min(a.x, p.x) < n.x + width && Math.max(a.y, p.y) > n.y && Math.min(a.y, p.y) < n.y + height
      })
    }

    expect(marker.position).toEqual({ x: -300, y: lower.y - rise(lower) + estimatedSize(lower).height + 32 })
    expect([upper, lower].filter(crosses).map(n => n.id)).toEqual([])
  })

  it("keeps the run marker by its trigger however low another node sits, so nothing trails below the Flow", () => {
    const low = { ...flow.nodes[0]!, id: "low", x: -500, y: 900 }

    expect(markerOf({ ...failing, nodes: [...failing.nodes, low] }).position).toEqual(markerOf(failing).position)
  })

  it("puts the run marker under the trigger's drawn height where the canvas knows it", () => {
    const { nodes } = toFlow(failing, undefined, () => ({ width: 100, height: 50 }))

    expect(nodes.find(n => n.id === "run")!.position).toEqual({ x: 40, y: 20 - rise(trigger) + 50 + 32 })
  })

  it("docks the run marker under the leftmost node of a Flow with no trigger", () => {
    expect(markerOf(flow).position).toEqual({ x: 0, y: estimatedSize(flow.nodes[0]!).height - rise(flow.nodes[0]!) + 32 })
  })

  it("offers the run marker on any Flow with nodes, so a run failure edge can be drawn from it", () => {
    expect(toFlow(flow).nodes.map(n => n.id)).toContain("run")
    expect(toFlow({ ...flow, nodes: [], edges: [] }).nodes).toEqual([])
  })

  it("keeps a bent error edge dashed and on its port", () => {
    const points = [{ x: 150, y: 250 }]
    const bent = { ...failing, edges: failing.edges.map(e => (e.from.port === "error" ? { ...e, points } : e)) }
    const edges = toFlow(bent).edges

    expect(edges.find(e => e.id === "run-b")).toMatchObject({ type: "bend", source: "run", targetHandle: "in", className: "edge-failure" })
  })

  it("keeps an invalid error edge dashed as well as flagged", () => {
    const edge = toFlow(failing, { nodes: new Set(), edges: new Set(["run-b"]) }).edges.find(e => e.id === "run-b")!

    expect(edge.className).toBe("edge-failure edge-invalid")
  })
})

describe("toFlow with timeout edges", () => {
  const asking: Flow = {
    ...flow,
    nodes: [...flow.nodes, { id: "ask", type: "human", label: "Ask", channels: [{ type: "ui" }], question: "Ok?", timeoutMin: 5, x: 150, y: 200 }] as Flow["nodes"],
    edges: [...flow.edges, { id: "ask-b", from: { node: "ask", port: "answered" }, to: { node: "b", port: "in" } }, { id: "ask-late", from: { node: "ask", port: "timeout" }, to: { node: "b", port: "in" } }, { id: "ask-back", from: { node: "ask", port: "timeout" }, to: { node: "a", port: "in" } }],
  }
  const edge = (id: string) => toFlow(asking).edges.find(e => e.id === id)!

  it("keeps a human node's answer options on the node it draws", () => {
    const options = { kind: "choice" as const, choices: ["yes", "no"] }
    const withOptions = { ...asking, nodes: asking.nodes.map(n => (n.type === "human" ? { ...n, options } : n)) }

    expect(toFlow(withOptions).nodes.find(n => n.id === "ask")?.data).toMatchObject({ node: { options } })
  })

  it("draws a timeout edge from the human node's own timeout port, dashed in the warning colour", () => {
    expect(edge("ask-late")).toMatchObject({ sourceHandle: "timeout", className: "edge-timeout", markerEnd: { color: "#f7e463" } })
    expect(edge("ask-b").className).toBeUndefined()
    expect(edge("ask-b").sourceHandle).toBe("answered")
  })

  it("keeps a backward timeout edge on its port, entering its target on the left", () => {
    expect(edge("ask-back")).toMatchObject({ sourceHandle: "timeout", targetHandle: "in", className: "edge-timeout" })
  })
})

describe("toFlow by port", () => {
  const ported: Flow = {
    ...emptyFlow(),
    nodes: [
      { id: "g", type: "gate", label: "G", cmd: ["true"], x: 0, y: 0 },
      { id: "d", type: "decision", label: "D", mode: "expr", expr: "true", x: 300, y: 0 },
      { id: "h", type: "human", label: "H", channels: [{ type: "ui" }], question: "?", timeoutMin: 5, x: 600, y: 0 },
      { id: "a", type: "agent", label: "A", prompt: "", output: {}, x: 900, y: 0 },
      { id: "z", type: "script", label: "Z", cmd: ["true"], x: 1200, y: 300 },
    ] as Flow["nodes"],
    edges: [
      { id: "pass", from: { node: "g", port: "pass" }, to: { node: "d", port: "in" } },
      { id: "fail", from: { node: "g", port: "fail" }, to: { node: "z", port: "in" } },
      { id: "yes", from: { node: "d", port: "yes" }, to: { node: "h", port: "in" } },
      { id: "no", from: { node: "d", port: "no" }, to: { node: "z", port: "in" } },
      { id: "answered", from: { node: "h", port: "answered" }, to: { node: "a", port: "in" } },
      { id: "timeout", from: { node: "h", port: "timeout" }, to: { node: "z", port: "in" } },
      { id: "out", from: { node: "a", port: "out" }, to: { node: "z", port: "in" } },
      { id: "error", from: { node: "run", port: "error" }, to: { node: "z", port: "in" } },
    ],
  }
  const edges = toFlow(ported).edges

  it.each(["pass", "fail", "yes", "no", "answered", "timeout", "out"])("lands the %s edge on its port's handle", port => {
    expect(edges.find(e => e.id === port)).toMatchObject({ sourceHandle: port, targetHandle: "in" })
  })

  it("dashes only the run's error edge as a failure, and styles the timeout edge as a timeout", () => {
    expect(edges.filter(e => e.className?.includes("edge-failure")).map(e => e.id)).toEqual(["error"])
    expect(edges.filter(e => e.className?.includes("edge-timeout")).map(e => e.id)).toEqual(["timeout"])
  })

  it("styles a gate's fail edge as an ordinary branch, though its when once read as a failure", () => {
    const old = { ...ported, edges: ported.edges.map(e => (e.id === "fail" ? { ...e, when: "output.exitCode != 0" } : e)) }
    expect(toFlow(old).edges.find(e => e.id === "fail")!.className).toBeUndefined()
  })
})

describe("toFlow with a port its source doesn't have", () => {
  // Validation flags such an edge; the canvas still draws it, so it can be selected and fixed.
  const moved: Flow = { ...flow, nodes: [...flow.nodes, { id: "g", type: "gate", label: "G", cmd: ["true"], x: 600, y: 0 }] as Flow["nodes"], edges: [{ id: "a-b", from: { node: "a", port: "pass" }, to: { node: "b", port: "in" } }] }

  it("draws it from the source's default port", () => {
    expect(toFlow(moved).edges[0]).toMatchObject({ sourceHandle: "out", targetHandle: "in" })
  })
})

describe("toFlow's failure edge on fl0-ticket-to-pr", () => {
  // Without the points the Flow's author drew, so the edge takes the route toFlow works out.
  // It goes to a Node near its start, so it's pointed at a far one here, to pass under the Nodes between.
  const real = { ...Flow.parse(ticketToPr), edges: Flow.parse(ticketToPr).edges.map(({ points: _, ...e }) => (e.from.node === "run" ? { ...e, to: { node: "open", port: "in" } } : e)) } as Flow
  const { nodes, edges } = toFlow(real)
  const marker = nodes.find(n => n.id === "run")!
  // Each Node's top as the canvas draws it, raised by its shape.
  const boxes = real.nodes.map(n => ({ id: n.id, x: n.x, y: n.y - rise(n), ...estimatedSize(n) }))
  const failure = edges.find(e => e.source === "run")!
  const target = boxes.find(b => b.id === failure.target)!
  // The pill's right handle, near enough, and the target's in handle on its left.
  const source = { x: marker.position.x + 80, y: marker.position.y + 10 }
  const end = { x: target.x, y: target.y + target.height / 2 }
  const { path } = runPath(source, end, (failure.data as { route: RunRoute }).route, 0)
  const points = [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => ({ x: Number(m[1]), y: Number(m[2]) }))
  const segments = points.slice(1).map((p, i) => [points[i]!, p] as const)

  it("is drawn as a run edge", () => {
    expect(failure.type).toBe("run")
  })

  it("crosses none of the Flow's Nodes", () => {
    const crossed = boxes.filter(b =>
      segments.some(([a, c]) => Math.max(a.x, c.x) > b.x && Math.min(a.x, c.x) < b.x + b.width && Math.max(a.y, c.y) > b.y && Math.min(a.y, c.y) < b.y + b.height - (b === target ? 1 : 0)),
    )

    expect(crossed.map(b => b.id)).toEqual([])
  })

  it("runs along below every Node of the Flow", () => {
    expect((failure.data as { route: RunRoute }).route.below).toBeGreaterThan(Math.max(...boxes.map(b => b.y + b.height)))
  })

  it("runs under every self-loop's drop it passes, and stays close under the Nodes it passes", () => {
    const run = segments.find(([a, c]) => a.y === c.y && Math.abs(c.x - a.x) > 200)!
    const y = run[0].y
    const passed = boxes.filter(b => b.x + b.width > Math.min(run[0].x, run[1].x) && b.x < Math.max(run[0].x, run[1].x))
    const looped = new Set(real.edges.filter(e => e.from.node === e.to.node).map(e => e.from.node))

    for (const b of passed.filter(b => looped.has(b.id))) expect(y).toBeGreaterThan(b.y + b.height + LOOP_DROP)
    expect(y - Math.max(...passed.map(b => b.y + b.height))).toBeLessThanOrEqual(LOOP_DROP + 16)
  })
})

describe("notes on the canvas", () => {
  const noted: Flow = { ...flow, notes: [{ id: "a", x: 10, y: 20, width: 480, height: 240, text: "# Why", color: "blue" }] }

  it("draws each note as a note node, before the Nodes and below the Edges, at its place and size", () => {
    const { nodes } = toFlow(noted)
    expect(nodes[0]).toMatchObject({ id: "note:a", type: "note", position: { x: 10, y: 20 }, width: 480, height: 240, zIndex: -1001, connectable: false, data: { note: noted.notes![0] } })
    expect(nodes.findIndex(n => n.id === "a")).toBeGreaterThan(0)
    expect(noteIdOf("note:a")).toBe("a")
    expect(noteIdOf("a")).toBeUndefined()
  })

  it("can't be selected or dragged on a read-only canvas", () => {
    expect(toFlow(noted, undefined, undefined, { readOnly: true }).nodes[0]).toMatchObject({ selectable: false, draggable: false, data: { readOnly: true } })
  })

  it("is left out of the minimap", () => {
    const note = toFlow(noted).nodes[0]!
    expect(typeColor(note)).toBe("transparent")
  })
})
