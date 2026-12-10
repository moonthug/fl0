import { describe, expect, it } from "vitest"
import { Flow, type FlowNode } from "@fl0/graph"
import bugToPr from "../../../../flows/bug-to-pr.json"
import prMerge from "../../../../flows/fl0-pr-merge.json"
import ticketToPr from "../../../../flows/fl0-ticket-to-pr.json"
import { LOOP_DROP } from "../edges/loopPath.ts"
import { placeNodes } from "./draft.ts"
import { backEdges, elkGraph, estimatedSize, layoutFlow, type Positions } from "./layout.ts"

const flow = Flow.parse(bugToPr)

function boxes(f: Flow, positions: Positions) {
  return f.nodes.map(n => ({ id: n.id, ...positions.get(n.id)!, ...estimatedSize(n) }))
}

const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

const box = (x1: number, y1: number, x2: number, y2: number) => ({ x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1) || 1, height: Math.abs(y2 - y1) || 1 })

describe("backEdges", () => {
  it("finds bug-to-pr's retry loop and nothing else", () => {
    expect([...backEdges(flow)]).toEqual(["gates-fail"])
  })

  it("leaves self-loops to LoopEdge", () => {
    const looped = { ...flow, edges: [...flow.edges, { id: "fix-fix", from: "fix", to: "fix" }] }
    expect(backEdges(looped).has("fix-fix")).toBe(false)
  })
})

describe("layoutFlow on bug-to-pr", () => {
  it("places every node", async () => {
    const positions = await layoutFlow(flow)
    expect([...positions.keys()].sort()).toEqual(flow.nodes.map(n => n.id).sort())
    for (const p of positions.values()) expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true)
  })

  it("places every node on the 16px grid, so a node dragged after Tidy stays in line", async () => {
    for (const [id, p] of await layoutFlow(flow)) expect([Math.abs(p.x % 16), Math.abs(p.y % 16)], id).toEqual([0, 0])
  })

  it("runs every forward edge left to right, and the retry loop right to left so it routes underneath", async () => {
    const positions = await layoutFlow(flow)
    const x = (id: string) => positions.get(id)!.x
    for (const e of flow.edges) {
      if (e.id === "gates-fail") expect(x(e.to)).toBeLessThan(x(e.from))
      else expect(x(e.to)).toBeGreaterThan(x(e.from))
    }
  })

  it("keeps nodes from overlapping", async () => {
    const all = boxes(flow, await layoutFlow(flow))
    for (const a of all) for (const b of all) if (a !== b) expect(overlap(a, b), `${a.id} / ${b.id}`).toBe(false)
  })

  it("leaves every forward edge's smoothstep path clear of the nodes it doesn't join", async () => {
    const all = boxes(flow, await layoutFlow(flow))
    const at = new Map(all.map(b => [b.id, b]))
    for (const e of flow.edges) {
      if (e.id === "gates-fail") continue
      const [a, b] = [at.get(e.from)!, at.get(e.to)!]
      const [x1, y1, x2, y2] = [a.x + a.width, a.y + a.height / 2, b.x, b.y + b.height / 2]
      const mid = (x1 + x2) / 2
      // Out of the right handle, across to halfway, up or down, then across into the left handle.
      const runs = [box(x1, y1, mid, y1), box(mid, Math.min(y1, y2), mid, Math.max(y1, y2)), box(mid, y2, x2, y2)]
      for (const other of all) {
        if (other === a || other === b) continue
        for (const run of runs) expect(overlap(run, other), `${e.id} crosses ${other.id}`).toBe(false)
      }
    }
  })

  it("uses the sizes it is given", async () => {
    const wide = (n: FlowNode) => ({ ...estimatedSize(n), width: n.id === "triage" ? 600 : estimatedSize(n).width })
    const positions = await layoutFlow(flow, wide)
    expect(positions.get("clear")!.x - positions.get("triage")!.x).toBeGreaterThanOrEqual(600)
  })

  it("leaves room under a node for its self-loop", async () => {
    const looped = Flow.parse({ ...bugToPr, edges: [...bugToPr.edges, { id: "ask-ask", from: "ask", to: "ask", label: "again" }] })
    const positions = await layoutFlow(looped)
    const ask = { ...positions.get("ask")!, ...estimatedSize(looped.nodes.find(n => n.id === "ask")!) }
    const loopBottom = ask.y + ask.height + LOOP_DROP
    for (const b of boxes(looped, positions)) {
      if (b.id === "ask") continue
      const under = b.x < ask.x + ask.width && ask.x < b.x + b.width && b.y > ask.y
      if (under) expect(b.y, b.id).toBeGreaterThan(loopBottom)
    }
  })

  it("gives the same layout every time", async () => {
    expect(await layoutFlow(flow)).toEqual(await layoutFlow(flow))
  })

  it("writes positions the schema accepts", async () => {
    const tidied = placeNodes(flow, await layoutFlow(flow))
    expect(Flow.safeParse(tidied).success).toBe(true)
  })
})

describe("layoutFlow on a decision", () => {
  const ticket = Flow.parse(ticketToPr)

  it("tells ELK the yes port is east and the no port south", () => {
    const clear = elkGraph(ticket).children!.find(c => c.id === "clear")!

    expect(clear.layoutOptions).toMatchObject({ "org.eclipse.elk.portConstraints": "FIXED_SIDE" })
    expect(clear.ports).toEqual([
      { id: "clear:yes", layoutOptions: { "org.eclipse.elk.port.side": "EAST" } },
      { id: "clear:no", layoutOptions: { "org.eclipse.elk.port.side": "SOUTH" } },
    ])
  })

  it("starts each decision edge at its port", () => {
    const edges = new Map(elkGraph(ticket).edges!.map(e => [e.id, e]))

    expect(edges.get("clear-yes")!.sources).toEqual(["clear:yes"])
    expect(edges.get("clear-no")!.sources).toEqual(["clear:no"])
    expect(edges.get("triage-clear")!.sources).toEqual(["triage"])
  })

  it("places both of fl0-ticket-to-pr's no branches below their decisions", async () => {
    const at = await layoutFlow(ticket)
    const centre = (id: string) => at.get(id)!.y + estimatedSize(ticket.nodes.find(n => n.id === id)!).height / 2

    expect(centre("ask")).toBeGreaterThan(centre("clear"))
    expect(centre("publish")).toBeGreaterThan(centre("web"))
  })

  it("lays out a Flow with a run failure edge, leaving that edge to the canvas's run handle", async () => {
    for (const f of [ticket, Flow.parse(prMerge)]) {
      expect(f.edges.some(e => e.from === "run")).toBe(true)
      expect(elkGraph(f).edges!.flatMap(e => e.sources)).not.toContain("run")
      expect((await layoutFlow(f)).size).toBe(f.nodes.length)
    }
  })
})
