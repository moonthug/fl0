import { describe, expect, it } from "vitest"
import type { Flow } from "@fl0/graph"
import { emptyFlow } from "./draft.ts"
import { toFlow } from "./toFlow.ts"

const flow: Flow = {
  ...emptyFlow(),
  nodes: [
    { id: "a", type: "script", label: "A", cmd: ["true"], x: 0, y: 0 },
    { id: "b", type: "script", label: "B", cmd: ["true"], x: 300, y: 0 },
  ] as Flow["nodes"],
  edges: [
    { id: "a-b", from: "a", to: "b" },
    { id: "b-b", from: "b", to: "b", label: "again", maxTraversals: 1 },
  ],
}

describe("toFlow", () => {
  it("draws a self-loop as a loop edge, and others as smoothstep", () => {
    const types = Object.fromEntries(toFlow(flow).edges.map(e => [e.id, e.type]))

    expect(types).toEqual({ "a-b": "smoothstep", "b-b": "loop" })
  })

  it("draws an edge with points as a bend edge carrying them", () => {
    const points = [{ x: 150, y: 100 }]
    const bent = { ...flow, edges: [{ ...flow.edges[0]!, points }, { ...flow.edges[1]!, points }] }
    const edges = toFlow(bent).edges

    expect(edges.map(e => [e.type, e.data])).toEqual([["bend", { points }], ["bend", { points }]])
  })

  it("draws an edge with no points, or an empty list, as before", () => {
    const empty = { ...flow, edges: flow.edges.map(e => ({ ...e, points: [] })) }

    expect(toFlow(empty).edges).toEqual(toFlow(flow).edges)
    expect(toFlow(flow).edges.map(e => e.data)).toEqual([undefined, undefined])
  })

  it("labels a self-loop with its label and limit", () => {
    expect(toFlow(flow).edges.find(e => e.id === "b-b")?.label).toBe("again · max 1")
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
    expect(good.markerEnd).not.toHaveProperty("color")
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
      { id: "fix-clear", from: "fix", to: "clear" },
      { id: "clear-yes", from: "clear", to: "build", when: "output = true", label: "yes" },
      { id: "clear-no", from: "clear", to: "ask", when: "output = false", label: "no" },
    ],
  })
  const edge = (f: Flow, id: string) => toFlow(f).edges.find(e => e.id === id)!

  it("sends yes out of the yes port", () => {
    expect(edge(decision({ x: 300, y: 300 }), "clear-yes").sourceHandle).toBe("yes")
  })

  it("sends no out of the bottom when its target is below", () => {
    expect(edge(decision({ x: 300, y: 300 }), "clear-no").sourceHandle).toBe("no-bottom")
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

    expect(e).toMatchObject({ sourceHandle: "no-bottom", targetHandle: "loop-in", type: "smoothstep" })
  })

  it("treats a no target in the decision's column as above or below, not a loop, though snapping nudged it left", () => {
    const above = edge(decision({ x: -4, y: -300 }), "clear-no")
    const below = edge(decision({ x: -4, y: 300 }), "clear-no")

    expect(above).toMatchObject({ sourceHandle: "no-top" })
    expect(above.targetHandle).toBeUndefined()
    expect(below).toMatchObject({ sourceHandle: "no-bottom" })
    expect(below.targetHandle).toBeUndefined()
  })

  it("keeps a bent no edge on the no port its target faces", () => {
    const f = decision({ x: 300, y: -300 })
    const bent = { ...f, edges: f.edges.map(e => (e.id === "clear-no" ? { ...e, points: [{ x: 100, y: -200 }] } : e)) }

    expect(edge(bent, "clear-no")).toMatchObject({ type: "bend", sourceHandle: "no-top" })
  })

  it("leaves other nodes' edges as they were", () => {
    expect(edge(decision({ x: 300, y: 300 }), "fix-clear").sourceHandle).toBeUndefined()
  })
})

describe("toFlow with the run's error edge", () => {
  const failing: Flow = {
    ...flow,
    edges: [...flow.edges, { id: "run-b", from: "run", to: "b", port: "error" }],
  }

  it("draws the error edge dashed in the error colour", () => {
    const edge = toFlow(failing).edges.find(e => e.id === "run-b")!

    expect(edge.className).toBe("edge-failure")
    expect(edge.markerEnd).toMatchObject({ color: "#ff6b4e" })
    expect(toFlow(failing).edges.find(e => e.id === "a-b")!.className).toBeUndefined()
  })

  it("draws the run's failure edge from a fixed run marker under the Flow, into its target from below so it crosses no node", () => {
    const { nodes, edges } = toFlow(failing)
    const marker = nodes.find(n => n.id === "run")!

    expect(marker).toMatchObject({ type: "run", draggable: false, selectable: false, deletable: false })
    expect(marker.position).toEqual({ x: 0, y: 160 })
    expect(edges.find(e => e.id === "run-b")).toMatchObject({ source: "run", target: "b", targetHandle: "loop-in", className: "edge-failure" })
    expect(edges.find(e => e.id === "run-b")).not.toHaveProperty("sourceHandle")
  })

  it("offers the run marker on any Flow with nodes, so a run failure edge can be drawn from it", () => {
    expect(toFlow(flow).nodes.map(n => n.id)).toContain("run")
    expect(toFlow({ ...flow, nodes: [], edges: [] }).nodes).toEqual([])
  })

  it("keeps a bent error edge dashed and on its port", () => {
    const points = [{ x: 150, y: 250 }]
    const bent = { ...failing, edges: failing.edges.map(e => (e.port === "error" ? { ...e, points } : e)) }
    const edges = toFlow(bent).edges

    expect(edges.find(e => e.id === "run-b")).toMatchObject({ type: "bend", source: "run", targetHandle: "loop-in", className: "edge-failure" })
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
    edges: [...flow.edges, { id: "ask-b", from: "ask", to: "b" }, { id: "ask-late", from: "ask", to: "b", port: "timeout" }, { id: "ask-back", from: "ask", to: "a", port: "timeout" }],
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
    expect(edge("ask-b").sourceHandle).toBeUndefined()
  })

  it("keeps a backward timeout edge on its port, entering its target from below", () => {
    expect(edge("ask-back")).toMatchObject({ sourceHandle: "timeout", targetHandle: "loop-in", className: "edge-timeout" })
  })
})
