import { MarkerType, type Edge, type Node } from "@xyflow/react"
import type { Flow, FlowNode } from "@fl0/graph"

export type CanvasNode = Node<{ node: FlowNode }, "step">

export function toFlow(flow: Flow): { nodes: CanvasNode[]; edges: Edge[] } {
  const x = new Map(flow.nodes.map(n => [n.id, n.x]))
  const runsBack = (from: string, to: string) => (x.get(to) ?? 0) < (x.get(from) ?? 0)

  const nodes: CanvasNode[] = flow.nodes.map(node => ({
    id: node.id,
    type: "step",
    position: { x: node.x, y: node.y },
    data: { node },
  }))

  const edges: Edge[] = flow.edges.map(edge => ({
    id: edge.id,
    source: edge.from,
    target: edge.to,
    // Backward edges (retry loops) leave and enter underneath, so they don't sit on top of the forward edge.
    ...(runsBack(edge.from, edge.to) && { sourceHandle: "loop-out", targetHandle: "loop-in" }),
    // A self-loop routes under its node (see LoopEdge), so its label clears the node's title.
    type: edge.from === edge.to ? "loop" : "smoothstep",
    label: [edge.label, edge.maxTraversals && `max ${edge.maxTraversals}`].filter(Boolean).join(" · ") || undefined,
    markerEnd: { type: MarkerType.ArrowClosed },
    animated: edge.maxTraversals !== undefined,
  }))

  return { nodes, edges }
}
