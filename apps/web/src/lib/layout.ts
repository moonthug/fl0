import { Position } from "@xyflow/react"
import ELK, { type ElkNode } from "elkjs/lib/elk.bundled.js"
import { RUN_SOURCE, type Flow, type FlowNode } from "@fl0/graph"
import type { Point } from "../edges/bendPath.ts"
import { LOOP_DROP } from "../edges/loopPath.ts"
import { handleIn } from "../nodes/handles.ts"
import { nameRoom, nodeSize, rise, type Size } from "../nodes/shapes.ts"
import { GRID, snap } from "./grid.ts"
import { backHandle, drawnPort } from "./ports.ts"

export type { Size }
export type Positions = Map<string, { x: number; y: number }>
// The handle each edge leaves and enters by.
export type Handles = ReadonlyMap<string, { from: string; to: string }>
// Where each edge turns, its ends included, from its source to its target.
export type Routes = Map<string, Point[]>

// Room under a Node for its self-loop and the loop's label.
const LOOP_ROOM = LOOP_DROP + 20

// A Node's size follows from its shape and name, so Tidy knows it before the browser has drawn anything.
export function estimatedSize(node: FlowNode): Size {
  return nodeSize(node)
}

// Kept clear above and below a Node: for its self-loop, or a decision's name, which can be on either side.
const roomOf = (node: FlowNode, looped: Set<string>) => Math.max(looped.has(node.id) ? LOOP_ROOM : 0, nameRoom(node))

const loopedNodes = (flow: Flow) => new Set(flow.edges.filter(e => e.from.node === e.to.node).map(e => e.from.node))

// Edges that run back to a node already on the path from a trigger (retry loops), found depth-first in the Flow's own order.
export function backEdges(flow: Flow): Set<string> {
  const out = new Map(flow.nodes.map(n => [n.id, flow.edges.filter(e => e.from.node === n.id && e.to.node !== n.id)]))
  const done = new Set<string>()
  const onPath = new Set<string>()
  const back = new Set<string>()

  const visit = (id: string) => {
    if (done.has(id)) return
    done.add(id)
    onPath.add(id)
    for (const e of out.get(id) ?? []) {
      if (onPath.has(e.to.node)) back.add(e.id)
      else visit(e.to.node)
    }
    onPath.delete(id)
  }

  const triggers = flow.nodes.filter(n => n.type === "trigger")
  for (const n of [...triggers, ...flow.nodes]) visit(n.id)

  return back
}

const OPTIONS = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.padding": "[top=0,left=0,bottom=0,right=0]",
  // Wide enough between columns for an edge's label, such as "yes" or "max 3", to sit on the edge.
  "elk.layered.spacing.nodeNodeBetweenLayers": "110",
  "elk.spacing.nodeNode": "70",
  "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
  // The canvas draws its own smoothstep edges, not ELK's routes, so an edge that skips a column must pass well clear of the node in it.
  "elk.spacing.edgeNode": "60",
  // Lines keep a grid square and a half apart, so they stay apart once each is on the grid.
  "elk.spacing.edgeEdge": String(1.5 * GRID),
  "elk.layered.spacing.edgeEdgeBetweenLayers": String(1.5 * GRID),
  // Room to leave a Node before turning, so a line never runs down its side.
  "elk.layered.spacing.edgeNodeBetweenLayers": String(2 * GRID),
  // Keeps the Flow's own order of nodes and edges where ELK has a free choice, so Tidy is predictable.
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
}

const FIXED_PORTS = { "org.eclipse.elk.portConstraints": "FIXED_POS" }
const SIDE: Record<Position, string> = { [Position.Right]: "EAST", [Position.Left]: "WEST", [Position.Bottom]: "SOUTH", [Position.Top]: "NORTH" }

// Each handle where NodeCard draws it, on the edge of ELK's box, so its routes end where the canvas's do and a no or fail branch goes below its Node.
function elkPort(node: FlowNode, handle: string, id: string, box: Size) {
  const { x, y, side } = handleIn(node, handle)
  const at = {
    // A switch's rows each have a height of their own; ELK's box is as much taller above as below.
    [Position.Right]: { x: box.width, y: y + (box.height - nodeSize(node).height) / 2 },
    [Position.Left]: { x: 0, y: box.height / 2 },
    [Position.Bottom]: { x, y: box.height },
    [Position.Top]: { x, y: 0 },
  }[side]

  return { id, ...at, width: 0, height: 0, layoutOptions: { "org.eclipse.elk.port.side": SIDE[side] } }
}

// Until the Nodes are placed: a back edge on the first port leaves underneath, every other by its own port.
function firstHandles(flow: Flow, back: Set<string>): Handles {
  return new Map(flow.edges.filter(e => e.from.node !== RUN_SOURCE).map(e => {
    const port = drawnPort(e, flow)!
    const from = flow.nodes.find(n => n.id === e.from.node)!

    return [e.id, { from: back.has(e.id) ? backHandle(from, port) : port, to: "in" }]
  }))
}

// Left to right in layers. Back edges are laid out reversed, so their target stays left of their source and
// toFlow routes them underneath; self-loops are left out and their node made taller, keeping LoopEdge's loop clear.
// It is made as much taller above as below, so ELK, which lines Nodes up by their middles, uses its real one.
export function elkGraph(flow: Flow, sizeOf: (node: FlowNode) => Size = estimatedSize, asked?: Handles): ElkNode {
  const back = backEdges(flow)
  const looped = loopedNodes(flow)
  const handles = asked ?? firstHandles(flow, back)
  const edges = flow.edges.filter(e => e.from.node !== e.to.node && e.from.node !== RUN_SOURCE)
  // A port for each edge, though they share a handle: ELK bundles edges that share a port, and bundles their neighbours in with them.
  const ports = new Map<string, { node: string; handle: string }>()
  const portFor = (node: string, handle: string) => {
    let id = `${node}:${handle}`
    for (let i = 2; ports.has(id); i++) id = `${node}:${handle}#${i}`
    ports.set(id, { node, handle })

    return id
  }
  const joined = edges.map(e => {
    const { from, to } = handles.get(e.id)!
    const [source, target] = [portFor(e.from.node, from), portFor(e.to.node, to)]

    return back.has(e.id) ? { id: e.id, sources: [target], targets: [source] } : { id: e.id, sources: [source], targets: [target] }
  })

  return {
    id: "root",
    layoutOptions: OPTIONS,
    children: flow.nodes.map(n => {
      const { width, height } = sizeOf(n)
      const box = { id: n.id, width, height: height + 2 * roomOf(n, looped) }

      return { ...box, layoutOptions: FIXED_PORTS, ports: [...ports].filter(([, p]) => p.node === n.id).map(([id, p]) => elkPort(n, p.handle, id, box)) }
    }),
    // The run's failure edge leaves from the canvas's run handle, not a node, so ELK has no shape to start it from.
    edges: joined,
  }
}

export async function layoutFlow(flow: Flow, sizeOf: (node: FlowNode) => Size = estimatedSize): Promise<Positions> {
  return (await layout(flow, sizeOf)).positions
}

export async function layout(flow: Flow, sizeOf: (node: FlowNode) => Size = estimatedSize, handles?: Handles): Promise<{ positions: Positions; routes: Routes }> {
  const graph = elkGraph(flow, sizeOf, handles)

  const laid = await new ELK().layout(graph)
  const looped = loopedNodes(flow)
  const byId = new Map(flow.nodes.map(n => [n.id, n]))
  // From the top of ELK's box to the y a Flow saves.
  const down = (id: string) => roomOf(byId.get(id)!, looped) + rise(byId.get(id)!)

  // On the canvas grid, so a node dragged after Tidy stays in line; ELK's spacing is far wider than the 8px this can move a node.
  const positions = new Map((laid.children ?? []).map(c => [c.id, { x: snap(c.x ?? 0), y: snap((c.y ?? 0) + down(c.id)) }]))
  const back = backEdges(flow)
  const routes = new Map((laid.edges ?? []).flatMap(e => {
    const section = e.sections?.[0]
    if (!section) return []
    const line = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint].map(({ x, y }) => ({ x, y }))

    return [[e.id, back.has(e.id) ? line.reverse() : line] as const]
  }))

  return { positions, routes }
}
