import { Position } from "@xyflow/react"
import { describe, expect, it } from "vitest"
import { Flow } from "@fl0/graph"
import { handleAt } from "../nodes/handles.ts"
import { nodeSize, rise, shapeOf } from "../nodes/shapes.ts"
import { draftNode, newEdge, updateNode } from "./draft.ts"
import { GRID } from "./grid.ts"
import { layoutFlow } from "./layout.ts"
import { toFlow } from "./toFlow.ts"

const at = { x: 0, y: 0 }
const CASES = [{ id: "good", when: "true" }, { id: "retry", when: "false" }]

const flow = () => Flow.parse({
  id: "test", name: "Test", version: 1, policy: { budgetUsd: 1 },
  nodes: [
    { id: "work", type: "agent", label: "Work", prompt: "", output: {}, x: 0, y: 160 },
    { id: "verdict", type: "decision", label: "Verdict", mode: "switch", cases: CASES, x: 320, y: 144 },
    { id: "done", type: "end", label: "Done", x: 640, y: 160 },
    { id: "gave-up", type: "end", label: "Gave up", x: 640, y: 320 },
  ],
  edges: [
    { id: "w-v", from: { node: "work", port: "out" }, to: { node: "verdict", port: "in" } },
    { id: "v-good", from: { node: "verdict", port: "good" }, to: { node: "done", port: "in" } },
    { id: "v-retry", from: { node: "verdict", port: "retry" }, to: { node: "work", port: "in" }, maxTraversals: 2 },
    { id: "v-else", from: { node: "verdict", port: "otherwise" }, to: { node: "gave-up", port: "in" }, label: "out of tries" },
  ],
})
const verdict = (f: Flow) => f.nodes.find(n => n.id === "verdict")!
const ports = (f: Flow) => Object.fromEntries(f.edges.filter(e => e.from.node === "verdict").map(e => [e.id, e.from.port]))

describe("a switch on the canvas", () => {
  it.each([1, 2, 3, 5])("keeps its way in and every way out on the grid with %i cases, however long its name", n => {
    for (const label of ["Short", "A much longer name that needs three or even four lines to fit in the card's header"]) {
      const node = { ...draftNode("decision"), mode: "switch", label, cases: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, when: "true" })) } as Flow["nodes"][number]
      const ys = ["in", ...Array.from({ length: n }, (_, i) => `c${i}`), "otherwise"].map(h => handleAt(node, h).y)

      expect(ys.every(y => y % GRID === 0)).toBe(true)
      expect(new Set(ys.slice(1)).size).toBe(n + 1)
      expect(Math.max(...ys)).toBeLessThan(node.y - rise(node) + nodeSize(node).height)
    }
  })

  it("is a card, and a boolean is still a diamond", () => {
    expect(shapeOf({ ...draftNode("decision"), mode: "switch" } as Flow["nodes"][number])).toBe("switch")
    expect(shapeOf(draftNode("decision"))).toBe("decision")
  })

  it("draws each edge from its own row, one that runs back too", () => {
    const { edges } = toFlow(flow())

    expect(edges.filter(e => e.source === "verdict").map(e => e.sourceHandle)).toEqual(["good", "retry", "otherwise"])
    expect(edges.find(e => e.id === "v-retry")).toMatchObject({ type: "bend", targetHandle: "in", data: { limit: 2 } })
    expect(edges.find(e => e.id === "v-good")).toMatchObject({ type: "smoothstep" })
    expect(handleAt(verdict(flow()), "retry").side).toBe(Position.Right)
  })

  it("runs the failure edge beneath its ways back", () => {
    const start = flow()
    const { edges } = toFlow({ ...start, edges: [...start.edges, { id: "run-end", from: { node: "run", port: "error" }, to: { node: "gave-up", port: "in" } }] } as Flow)
    const data = (id: string) => edges.find(e => e.id === id)!.data as { points?: { y: number }[]; route?: { below: number } }

    expect(data("run-end").route!.below).toBeGreaterThan(Math.max(...data("v-retry").points!.map(p => p.y)))
  })

  it("is laid out by Tidy", async () => {
    const placed = await layoutFlow(flow())

    expect(placed.size).toBe(4)
    expect(placed.get("done")!.x).toBeGreaterThan(placed.get("verdict")!.x)
  })
})

describe("editing a switch", () => {
  it("leaves a new edge on the row it was drawn from, with no label to repeat it", () => {
    expect(newEdge(flow(), "verdict", "done", "retry")).toMatchObject({ from: { port: "retry" } })
    expect(newEdge(flow(), "verdict", "done", "retry")).not.toHaveProperty("label")
  })

  it("takes a case's edges along when it is renamed", () => {
    const next = updateNode(flow(), "verdict", { cases: [CASES[0]!, { ...CASES[1]!, id: "again" }] })

    expect(ports(next)).toEqual({ "v-good": "good", "v-retry": "again", "v-else": "otherwise" })
  })

  it("keeps every edge where it was when cases change places", () => {
    expect(ports(updateNode(flow(), "verdict", { cases: [CASES[1]!, CASES[0]!] }))).toEqual(ports(flow()))
  })

  it("takes a removed case's edges away, and no others", () => {
    expect(ports(updateNode(flow(), "verdict", { cases: [CASES[0]!] }))).toEqual({ "v-good": "good", "v-else": "otherwise" })
  })

  it("turns a boolean into a switch that decides the same way, and back", () => {
    const start = flow()
    const boolean = { ...start, nodes: start.nodes.map(n => (n.id === "verdict" ? { ...draftNode("decision", "verdict"), expr: "trigger.ok" } as typeof n : n)), edges: [
      { id: "v-yes", from: { node: "verdict", port: "yes" }, to: { node: "done", port: "in" }, label: "yes" },
      { id: "v-no", from: { node: "verdict", port: "no" }, to: { node: "gave-up", port: "in" }, label: "nope" },
    ] }
    const made = updateNode(boolean, "verdict", { mode: "switch" })

    expect(verdict(made)).toMatchObject({ mode: "switch", cases: [{ id: "yes", when: "trigger.ok" }] })
    expect(made.edges).toMatchObject([{ from: { port: "yes" } }, { from: { port: "otherwise" }, label: "nope" }])
    expect(ports(updateNode(made, "verdict", { mode: "expr" }))).toEqual({ "v-yes": "yes", "v-no": "no" })
  })
})
