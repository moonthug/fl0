import type { Edge } from "@xyflow/react"
import { RUN_SOURCE, type Flow, type FlowNode } from "@fl0/graph"
import type { Point } from "../edges/bendPath.ts"
import { isHorizontal, simplify, squared } from "../edges/corners.ts"
import { handleAt } from "../nodes/handles.ts"
import { rise } from "../nodes/shapes.ts"
import { placeNodes } from "./draft.ts"
import { lineOf } from "./edgeLine.ts"
import { snap } from "./grid.ts"
import { estimatedSize, layout, type Handles, type Size } from "./layout.ts"
import { toFlow } from "./toFlow.ts"

// Two lines nearer than this read as one; less than this much of a shared stretch is only a crossing.
const TOUCHING = 6

type Line = { edge: Edge; points: Point[] }

// Lays the Flow out and keeps ELK's route for each edge whose own would run over another line or through a Node.
// Every other edge is left to route itself, so it still follows its Nodes when they are moved.
export async function tidyFlow(flow: Flow, sizeOf: (node: FlowNode) => Size = estimatedSize): Promise<Flow> {
  let handles: Handles | undefined
  let laid = await layout(flow, sizeOf)
  let tidied = placeNodes(flow, laid.positions)

  // Which side a no port or a back edge uses depends on where the Nodes land, so ELK is told and asked again.
  for (let pass = 0; pass < 3; pass++) {
    const drawn = handlesOf(tidied, sizeOf)
    if (agree(flow, handles, drawn)) break
    handles = drawn
    laid = await layout(flow, sizeOf, handles)
    tidied = placeNodes(flow, laid.positions)
  }

  const routes = new Map<string, Point[]>()
  for (const edge of drawnEdges(tidied, sizeOf)) {
    const route = laid.routes.get(edge.id)
    const kept = route && onGrid(edge, route, tidied)
    if (kept) routes.set(edge.id, kept)
  }

  return withRoutes(tidied, routes, sizeOf)
}

const drawnEdges = (flow: Flow, sizeOf: (node: FlowNode) => Size) => toFlow(flow, undefined, sizeOf).edges.filter(e => e.source !== RUN_SOURCE)

function handlesOf(flow: Flow, sizeOf: (node: FlowNode) => Size): Handles {
  return new Map(drawnEdges(flow, sizeOf).map(e => [e.id, { from: e.sourceHandle!, to: e.targetHandle! }]))
}

function agree(flow: Flow, asked: Handles | undefined, drawn: Handles): boolean {
  return asked !== undefined && flow.edges.every(e => asked.get(e.id)?.from === drawn.get(e.id)?.from && asked.get(e.id)?.to === drawn.get(e.id)?.to)
}

// ELK's route with its ends on the handles as drawn, and each stretch between on the grid; undefined when it leaves from another side.
function onGrid(edge: Edge, route: readonly Point[], flow: Flow): Point[] | undefined {
  const line = simplify(route)
  const [source, target] = endsOf(edge, flow)
  if (line.length < 3) return undefined
  const inner = line.slice(1, -1).map(p => ({ x: snap(p.x), y: snap(p.y) }))
  const [first, last] = [inner[0]!, inner.at(-1)!]
  if (isHorizontal(line[0]!, line[1]!)) first.y = source.y
  else first.x = source.x
  if (isHorizontal(line.at(-2)!, line.at(-1)!)) last.y = target.y
  else last.x = target.x

  return squared(source, inner, target).slice(1, -1)
}

function endsOf(edge: Edge, flow: Flow) {
  const node = (id: string) => flow.nodes.find(n => n.id === id)!

  return [handleAt(node(edge.source), edge.sourceHandle!), handleAt(node(edge.target), edge.targetHandle!)] as const
}

// Every edge's line as the canvas draws it.
export function linesOf(flow: Flow, sizeOf: (node: FlowNode) => Size = estimatedSize): Line[] {
  const node = new Map(flow.nodes.map(n => [n.id, n]))

  return drawnEdges(flow, sizeOf).map(edge => ({ edge, points: lineOf(edge, node.get(edge.source)!, node.get(edge.target)!, sizeOf) }))
}

const stretches = ({ points }: Line) => points.slice(1).map((b, i) => ({ a: points[i]!, b, flat: isHorizontal(points[i]!, b) }))

// How far two lines run along each other. Edges that share a handle are meant to: they read as one line that splits or joins.
export function overlap(one: Line, two: Line): number {
  const [e, f] = [one.edge, two.edge]
  if ((e.source === f.source && e.sourceHandle === f.sourceHandle) || (e.target === f.target && e.targetHandle === f.targetHandle)) return 0
  let total = 0

  for (const s of stretches(one)) for (const t of stretches(two)) {
    if (s.flat !== t.flat) continue
    const [along, off] = s.flat ? (["x", "y"] as const) : (["y", "x"] as const)
    if (Math.abs(s.a[off] - t.a[off]) >= TOUCHING) continue
    const shared = Math.min(Math.max(s.a[along], s.b[along]), Math.max(t.a[along], t.b[along])) - Math.max(Math.min(s.a[along], s.b[along]), Math.min(t.a[along], t.b[along]))
    if (shared > TOUCHING) total += shared
  }

  return total
}

// The Nodes a line runs through, its own two left out.
export function crossed(line: Line, flow: Flow, sizeOf: (node: FlowNode) => Size = estimatedSize): string[] {
  return flow.nodes.filter(n => {
    if (n.id === line.edge.source || n.id === line.edge.target) return false
    const { width, height } = sizeOf(n)
    const top = n.y - rise(n)

    return stretches(line).some(({ a, b }) => Math.min(a.x, b.x) < n.x + width && Math.max(a.x, b.x) > n.x && Math.min(a.y, b.y) < top + height && Math.max(a.y, b.y) > top)
  }).map(n => n.id)
}

// Gives ELK's route to one edge in trouble at a time, the worst first, until none is left or none has a route to take.
function withRoutes(flow: Flow, routes: ReadonlyMap<string, Point[]>, sizeOf: (node: FlowNode) => Size): Flow {
  let now = flow

  for (;;) {
    const lines = linesOf(now, sizeOf)
    const trouble = (line: Line) => crossed(line, now, sizeOf).length * 1000 + lines.reduce((sum, other) => sum + (other === line ? 0 : overlap(line, other)), 0)
    const worst = lines
      .filter(l => routes.has(l.edge.id) && !l.edge.data?.points)
      .map(l => ({ id: l.edge.id, trouble: trouble(l) }))
      .reduce((a, b) => (b.trouble > a.trouble ? b : a), { id: "", trouble: 0 })
    if (!worst.trouble) return now
    now = { ...now, edges: now.edges.map(e => (e.id === worst.id ? { ...e, points: routes.get(e.id)! } : e)) }
  }
}

