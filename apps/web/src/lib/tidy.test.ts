import { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { isHorizontal } from "../edges/corners.ts"
import { draftNode, emptyFlow, newEdge, takeLayout } from "./draft.ts"
import { crossed, linesOf, overlap, tidyFlow } from "./tidy.ts"

// Every Flow the repo ships, so a new one is checked without editing this test.
const shipped = Object.entries(import.meta.glob<{ default: unknown }>("../../../../flows/*.json", { eager: true })).map(([path, mod]) => [path.split("/").at(-1)!, Flow.parse(mod.default)] as const)

describe.each(shipped)("Tidy on %s", (_, flow) => {
  it("runs no line along another edge's or through a Node", async () => {
    const tidied = await tidyFlow(flow)
    const lines = linesOf(tidied)

    expect(lines.flatMap((a, i) => lines.slice(i + 1).filter(b => overlap(a, b)).map(b => `${a.edge.id} / ${b.edge.id}`)), "overlaps").toEqual([])
    expect(lines.flatMap(l => crossed(l, tidied).map(n => `${l.edge.id} through ${n}`)), "through a Node").toEqual([])
  })

  it("routes only the few edges that need it, so the rest still follow their Nodes", async () => {
    const tidied = await tidyFlow(flow)
    expect(tidied.edges.filter(e => e.points).length).toBeLessThanOrEqual(Math.ceil(flow.edges.length / 10))
  })

  it("leaves each Node a grid square before a routed line turns", async () => {
    for (const { edge, points } of linesOf(await tidyFlow(flow)).filter(l => l.edge.data?.points)) {
      const [first, second] = [points[0]!, points[1]!]
      expect(Math.hypot(second.x - first.x, second.y - first.y), edge.id).toBeGreaterThanOrEqual(16)
    }
  })

  it("changes nothing the second time", async () => {
    const tidied = await tidyFlow(flow)
    expect(takeLayout(tidied, await tidyFlow(tidied))).toBe(tidied)
  })
})

describe("tidyFlow", () => {
  // a to d skips the two Nodes between, which its own route would run straight through.
  const nodes = ["a", "b", "c", "d"].map(id => ({ ...draftNode("script", id) }))
  const edge = (from: string, to: string) => newEdge({ ...emptyFlow(), nodes }, from, to)
  const skipping = { ...emptyFlow(), nodes, edges: [edge("a", "b"), edge("b", "c"), edge("c", "d"), edge("a", "d")] } as Flow

  it("takes an edge that skips Nodes round them, square and on the grid", async () => {
    const tidied = await tidyFlow(skipping)
    const lines = linesOf(tidied)
    for (const l of lines) {
      expect(crossed(l, tidied), l.edge.id).toEqual([])
      expect(l.points.slice(1).every((b, i) => isHorizontal(l.points[i]!, b) || b.x === l.points[i]!.x), l.edge.id).toBe(true)
    }
    for (const p of tidied.edges.flatMap(e => e.points ?? [])) expect(p.y % 16, JSON.stringify(p)).toBeCloseTo(0)
  })

  it("replaces a route drawn by hand", async () => {
    const bent = { ...skipping, edges: skipping.edges.map((e, i) => (i === 0 ? { ...e, points: [{ x: 5, y: 999 }] } : e)) }
    expect((await tidyFlow(bent)).edges[0]!.points).toBeUndefined()
  })

  it("takes only the layout into a draft edited meanwhile", async () => {
    const tidied = await tidyFlow(skipping)
    const renamed = { ...skipping, nodes: skipping.nodes.map(n => (n.id === "b" ? { ...n, label: "Renamed" } : n)) }
    const next = takeLayout(renamed, tidied)
    expect(next.nodes.find(n => n.id === "b")!.label).toBe("Renamed")
    expect(next.nodes.map(n => n.x)).toEqual(tidied.nodes.map(n => n.x))
  })
})
