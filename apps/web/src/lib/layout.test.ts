import { describe, expect, it } from "vitest"
import { Flow, PORTS, portOf, RUN_SOURCE, type FlowNode } from "@fl0/graph"
import bugToPr from "../../../../flows/bug-to-pr.json"
import prMerge from "../../../../flows/fl0-pr-merge.json"
import ticketToPr from "../../../../flows/fl0-ticket-to-pr.json"
import prReview from "../../../../flows/pr-review.json"
import { LOOP_DROP } from "../edges/loopPath.ts"
import { SHAPES, SIZE } from "../nodes/shapes.ts"
import { placeNodes } from "./draft.ts"
import { backEdges, elkGraph, estimatedSize, layoutFlow, type Positions } from "./layout.ts"
import { NO_TOP } from "./ports.ts"
import { toFlow } from "./toFlow.ts"

const flow = Flow.parse(bugToPr)

function boxes(f: Flow, positions: Positions) {
  return f.nodes.map(n => ({ id: n.id, ...positions.get(n.id)!, ...estimatedSize(n) }))
}

const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

const box = (x1: number, y1: number, x2: number, y2: number) => ({ x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1) || 1, height: Math.abs(y2 - y1) || 1 })

describe("estimatedSize", () => {
  it("is the fixed size of the node's shape", () => {
    for (const n of flow.nodes) expect(estimatedSize(n), n.id).toEqual(SIZE[SHAPES[n.type].kind])
    expect(estimatedSize(flow.nodes.find(n => n.type === "agent")!)).toEqual({ width: 188, height: 60 })
  })
})

describe("backEdges", () => {
  it("finds bug-to-pr's loops back to fix and nothing else", () => {
    expect([...backEdges(flow)].sort()).toEqual(["browser-fail", "gates-fail", "review-fail", "reviews-fail"])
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

  it("runs every forward edge left to right, and the loops right to left so they route underneath", async () => {
    const positions = await layoutFlow(flow)
    const x = (id: string) => positions.get(id)!.x
    const back = backEdges(flow)
    for (const e of flow.edges) {
      // The run's error edge leaves from the canvas's run handle, not a Node.
      if (e.from === RUN_SOURCE) continue
      if (back.has(e.id)) expect(x(e.to)).toBeLessThan(x(e.from))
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
    const back = backEdges(flow)
    for (const e of flow.edges) {
      if (back.has(e.id) || e.from === RUN_SOURCE) continue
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
    expect(edges.get("triage-clear")!.sources).toEqual(["triage:out"])
  })

  it("places a decision's no branch below it: fl0-ticket-to-pr's clear and pr-review's web", async () => {
    const centreIn = async (f: Flow) => {
      const at = await layoutFlow(f)

      return (id: string) => at.get(id)!.y + estimatedSize(f.nodes.find(n => n.id === id)!).height / 2
    }
    const [ticketAt, reviewAt] = [await centreIn(ticket), await centreIn(Flow.parse(prReview))]

    expect(ticketAt("ask")).toBeGreaterThan(ticketAt("clear"))
    expect(reviewAt("end-approved")).toBeGreaterThan(reviewAt("web"))
  })

  it("lays out a Flow with a run failure edge, leaving that edge to the canvas's run handle", async () => {
    for (const f of [Flow.parse(prMerge), ticket]) {
      expect(f.edges.some(e => e.from === "run")).toBe(true)
      expect(elkGraph(f).edges!.flatMap(e => e.sources)).not.toContain("run")
      expect((await layoutFlow(f)).size).toBe(f.nodes.length)
    }
  })
})

// Every Flow the repo ships, so a new one is checked without editing this test.
const shipped = Object.entries(import.meta.glob<{ default: unknown }>("../../../../flows/*.json", { eager: true }))

describe("Tidy on every shipped Flow", () => {
  it("finds the Flows", () => expect(shipped.length).toBeGreaterThan(3))

  it.each(shipped)("%s keeps its Nodes apart at their fixed sizes", async (_, mod) => {
    const f = Flow.parse(mod.default)
    const all = boxes(f, await layoutFlow(f))
    for (const n of f.nodes) expect(estimatedSize(n), n.id).toEqual(SIZE[SHAPES[n.type].kind])
    for (const a of all) for (const b of all) if (a !== b) expect(overlap(a, b), `${a.id} / ${b.id}`).toBe(false)
  })

  // Tidy draws an Edge that skips columns straight along its source's row, at any Node size; these two are the ones that do.
  const KNOWN_CROSSINGS: Record<string, string[]> = {
    "pr-review": ["review-changes crosses gpt-review, post-gpt"],
  }

  it.each(shipped)("%s leaves every forward edge out of a right handle clear of the nodes it doesn't join", async (_, mod) => {
    const f = Flow.parse(mod.default)
    const all = boxes(f, await layoutFlow(f))
    const at = new Map(all.map(b => [b.id, b]))
    const type = new Map(f.nodes.map(n => [n.id, n.type]))
    const crossings: string[] = []
    let checked = 0
    for (const e of f.edges) {
      if (e.from === RUN_SOURCE || e.from === e.to) continue
      const [a, b] = [at.get(e.from)!, at.get(e.to)!]
      // A back edge routes underneath from the loop handle, and a branch's other way leaves from the top or bottom.
      if (b.x <= a.x || portOf(e, f) !== PORTS[type.get(e.from)!][0]!.id) continue
      const [x1, y1, x2, y2] = [a.x + a.width, a.y + a.height / 2, b.x, b.y + b.height / 2]
      const mid = (x1 + x2) / 2
      // Out of the right handle, across to halfway, up or down, then across into the left handle.
      const runs = [box(x1, y1, mid, y1), box(mid, Math.min(y1, y2), mid, Math.max(y1, y2)), box(mid, y2, x2, y2)]
      const crossed = all.filter(other => other !== a && other !== b && runs.some(run => overlap(run, other))).map(other => other.id)
      if (crossed.length > 0) crossings.push(`${e.id} crosses ${crossed.join(", ")}`)
      checked++
    }
    expect(checked).toBeGreaterThan(0)
    expect(crossings).toEqual(KNOWN_CROSSINGS[f.id] ?? [])
  })

  it.each(shipped)("%s keeps every edge on its port's handle", async (_, mod) => {
    const f = Flow.parse(mod.default)
    expect(f.edges.filter(e => e.guessed).map(e => e.id), "guessed ports").toEqual([])
    const tidied = placeNodes(f, await layoutFlow(f))
    const node = new Map(tidied.nodes.map(n => [n.id, n]))
    const elk = new Map(elkGraph(f).edges!.map(e => [e.id, e]))

    for (const drawn of toFlow(tidied).edges) {
      const edge = tidied.edges.find(e => e.id === drawn.id)!
      if (edge.from === RUN_SOURCE) continue
      const from = node.get(edge.from)!
      const port = portOf(edge, tidied)!
      // Only a back edge on the default port leaves from underneath; every other port keeps its own handle.
      const back = edge.from !== edge.to && node.get(edge.to)!.x < from.x
      const allowed = back && port === PORTS[from.type][0]!.id ? ["loop-out"] : port === "no" ? ["no", NO_TOP] : [port]
      expect(allowed, edge.id).toContain(drawn.sourceHandle)
      if (edge.from !== edge.to) expect([...elk.get(edge.id)!.sources, ...elk.get(edge.id)!.targets], edge.id).toContain(`${edge.from}:${port}`)
    }
  })
})

describe("elkGraph's ports", () => {
  const f = Flow.parse({
    id: "ports", name: "Ports", version: 0, policy: { budgetUsd: 1, guard: [], protect: [] }, workspace: { type: "shared" },
    nodes: [
      { id: "t", type: "trigger", label: "T", source: "manual", x: 0, y: 0 },
      { id: "g", type: "gate", label: "G", cmd: ["true"], x: 0, y: 0 },
      { id: "h", type: "human", label: "H", channels: [{ type: "ui" }], question: "?", timeoutMin: 5, x: 0, y: 0 },
      { id: "a", type: "script", label: "A", cmd: ["true"], x: 0, y: 0 },
      { id: "b", type: "script", label: "B", cmd: ["true"], x: 0, y: 0 },
    ],
    edges: [
      { id: "t-g", from: "t", to: "g" },
      { id: "pass", from: "g", to: "h", port: "pass" },
      { id: "fail", from: "g", to: "b", port: "fail" },
      { id: "answered", from: "h", to: "a", port: "answered" },
      { id: "timeout", from: "h", to: "b", port: "timeout" },
    ],
  })
  const graph = elkGraph(f)
  const sources = new Map(graph.edges!.map(e => [e.id, e.sources]))
  const side = (id: string) => graph.children!.flatMap(c => c.ports ?? []).find(p => p.id === id)!.layoutOptions!["org.eclipse.elk.port.side"]

  it("starts a gate's fail and a human's timeout at their own ports", () => {
    expect(sources.get("pass")).toEqual(["g:pass"])
    expect(sources.get("fail")).toEqual(["g:fail"])
    expect(sources.get("answered")).toEqual(["h:answered"])
    expect(sources.get("timeout")).toEqual(["h:timeout"])
  })

  it("puts each port on the side NodeCard draws it", () => {
    expect([side("g:pass"), side("g:fail"), side("h:answered"), side("h:timeout")]).toEqual(["EAST", "SOUTH", "EAST", "NORTH"])
  })
})

describe("elkGraph with a port its source doesn't have", () => {
  const f = Flow.parse(prMerge)
  const first = f.edges.find(e => e.from !== RUN_SOURCE && f.nodes.find(n => n.id === e.from)?.type === "store")!
  const broken = { ...f, edges: f.edges.map(e => (e.id === first.id ? { ...e, port: "pass" } : e)) }

  it("starts the edge at the source's default port", () => {
    expect(elkGraph(broken).edges!.find(e => e.id === first.id)!.sources).toEqual([`${first.from}:out`])
  })

  it("still lays the Flow out", async () => {
    expect((await layoutFlow(broken)).size).toBe(f.nodes.length)
  })
})
