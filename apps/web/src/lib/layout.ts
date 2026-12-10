import ELK, { type ElkNode } from "elkjs/lib/elk.bundled.js"
import { RUN_SOURCE, type Flow, type FlowEdge, type FlowNode } from "@fl0/graph"
import { LOOP_DROP } from "../edges/loopPath.ts"
import { CONTENT_WIDTH, SHAPES, frame } from "../nodes/shapes.ts"
import { isNoEdge } from "./decisionPorts.ts"
import { snap } from "./grid.ts"

export type Size = { width: number; height: number }
export type Positions = Map<string, { x: number; y: number }>

// A node's label wraps to a height only the browser knows; before it has drawn, assume two lines of text.
const CONTENT_HEIGHT = 40
// Room for a self-loop's label under the loop's bottom run.
const LOOP_LABEL = 20

export function estimatedSize(node: FlowNode): Size {
  const { kind } = SHAPES[node.type]
  const { width, height } = frame(kind, { width: CONTENT_WIDTH[kind], height: CONTENT_HEIGHT })

  return { width, height }
}

// Edges that run back to a node already on the path from a trigger (retry loops), found depth-first in the Flow's own order.
export function backEdges(flow: Flow): Set<string> {
  const out = new Map(flow.nodes.map(n => [n.id, flow.edges.filter(e => e.from === n.id && e.to !== n.id)]))
  const done = new Set<string>()
  const onPath = new Set<string>()
  const back = new Set<string>()

  const visit = (id: string) => {
    if (done.has(id)) return
    done.add(id)
    onPath.add(id)
    for (const e of out.get(id) ?? []) {
      if (onPath.has(e.to)) back.add(e.id)
      else visit(e.to)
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
  // Keeps the Flow's own order of nodes and edges where ELK has a free choice, so Tidy is predictable.
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
}

// A decision's yes Edges leave east and its no Edges south, so Tidy puts a no branch below its decision.
const DECISION_PORTS = { "org.eclipse.elk.portConstraints": "FIXED_SIDE" }
const portSide = (side: "EAST" | "SOUTH") => ({ "org.eclipse.elk.port.side": side })

// Left to right in layers. Back edges are laid out reversed, so their target stays left of their source and
// toFlow routes them underneath; self-loops are left out and their node made taller, keeping LoopEdge's loop clear.
export function elkGraph(flow: Flow, sizeOf: (node: FlowNode) => Size = estimatedSize): ElkNode {
  const back = backEdges(flow)
  const looped = new Set(flow.edges.filter(e => e.from === e.to).map(e => e.from))
  const decisions = new Set(flow.nodes.filter(n => n.type === "decision").map(n => n.id))
  const source = (e: FlowEdge) => (decisions.has(e.from) ? `${e.from}:${isNoEdge(e) ? "no" : "yes"}` : e.from)

  return {
    id: "root",
    layoutOptions: OPTIONS,
    children: flow.nodes.map(n => {
      const { width, height } = sizeOf(n)
      const box = { id: n.id, width, height: height + (looped.has(n.id) ? LOOP_DROP + LOOP_LABEL : 0) }
      if (!decisions.has(n.id)) return box

      return {
        ...box,
        layoutOptions: DECISION_PORTS,
        ports: [
          { id: `${n.id}:yes`, layoutOptions: portSide("EAST") },
          { id: `${n.id}:no`, layoutOptions: portSide("SOUTH") },
        ],
      }
    }),
    // The run's failure edge leaves from the canvas's run handle, not a node, so ELK has no shape to start it from.
    edges: flow.edges
      .filter(e => e.from !== e.to && e.from !== RUN_SOURCE)
      .map(e => (back.has(e.id) ? { id: e.id, sources: [e.to], targets: [source(e)] } : { id: e.id, sources: [source(e)], targets: [e.to] })),
  }
}

export async function layoutFlow(flow: Flow, sizeOf: (node: FlowNode) => Size = estimatedSize): Promise<Positions> {
  const graph = elkGraph(flow, sizeOf)

  const laid = await new ELK().layout(graph)

  // On the canvas grid, so a node dragged after Tidy stays in line; ELK's spacing is far wider than the 8px this can move a node.
  return new Map((laid.children ?? []).map(c => [c.id, { x: snap(c.x ?? 0), y: snap(c.y ?? 0) }]))
}
