import { MarkerType, type Edge, type Node } from "@xyflow/react"
import type { Flow, FlowNode } from "@fl0/graph"
import type { IssueTargets } from "./issues.ts"

export type CanvasNode = Node<{ node: FlowNode; invalid: boolean }, "step">

// SVG markers take a colour, not a class, so this is the theme's --color-error written out.
const INVALID_MARKER = { type: MarkerType.ArrowClosed, color: "#ff6b4e" }

export function toFlow(flow: Flow, invalid?: IssueTargets): { nodes: CanvasNode[]; edges: Edge[] } {
  const x = new Map(flow.nodes.map(n => [n.id, n.x]))
  const runsBack = (from: string, to: string) => (x.get(to) ?? 0) < (x.get(from) ?? 0)

  const nodes: CanvasNode[] = flow.nodes.map(node => ({
    id: node.id,
    type: "step",
    position: { x: node.x, y: node.y },
    data: { node, invalid: invalid?.nodes.has(node.id) ?? false },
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
    ...(invalid?.edges.has(edge.id) && { className: "edge-invalid", markerEnd: INVALID_MARKER }),
    animated: edge.maxTraversals !== undefined,
  }))

  return { nodes, edges }
}
