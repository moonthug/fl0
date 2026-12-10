import { MarkerType, type Edge, type Node } from "@xyflow/react"
import type { Flow, FlowEdge, FlowNode } from "@fl0/graph"
import { NO_BOTTOM, NO_TOP, YES, isNoEdge, noSide } from "./decisionPorts.ts"
import type { IssueTargets } from "./issues.ts"
import { estimatedSize, type Size } from "./layout.ts"

export type CanvasNode = Node<{ node: FlowNode; invalid: boolean }, "step">

// SVG markers take a colour, not a class, so this is the theme's --color-error written out.
const INVALID_MARKER = { type: MarkerType.ArrowClosed, color: "#ff6b4e" }

// `sizeOf` gives the drawn size where the canvas knows it, so a decision's no port faces its target's true centre.
export function toFlow(
  flow: Flow,
  invalid?: IssueTargets,
  sizeOf: (node: FlowNode) => Size = estimatedSize,
): { nodes: CanvasNode[]; edges: Edge[] } {
  const byId = new Map(flow.nodes.map(n => [n.id, n]))
  const runsBack = (from: string, to: string) => (byId.get(to)?.x ?? 0) < (byId.get(from)?.x ?? 0)
  const centreY = (n: FlowNode) => n.y + sizeOf(n).height / 2

  // Worked out from positions on every draw, so the no port follows its target as nodes move.
  const handles = (edge: FlowEdge): Pick<Edge, "sourceHandle" | "targetHandle"> => {
    const from = byId.get(edge.from)
    const back = runsBack(edge.from, edge.to)
    const loop = back ? { targetHandle: "loop-in" } : {}
    if (from?.type !== "decision" || edge.from === edge.to) return back ? { sourceHandle: "loop-out", ...loop } : {}
    if (!isNoEdge(edge)) return { sourceHandle: back ? "loop-out" : YES, ...loop }
    const to = byId.get(edge.to)
    // A no target in the decision's own column sits above or below it, even when snapping has nudged it left.
    const noLoop = back && to !== undefined && to.x + sizeOf(to).width / 2 < from.x
    if (noLoop || !to) return { sourceHandle: NO_BOTTOM, ...(noLoop && { targetHandle: "loop-in" }) }

    return { sourceHandle: noSide(centreY(from), centreY(to)) === "top" ? NO_TOP : NO_BOTTOM }
  }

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
    ...handles(edge),
    // A self-loop routes under its node (see LoopEdge), so its label clears the node's title.
    type: edge.from === edge.to ? "loop" : "smoothstep",
    label: [edge.label, edge.maxTraversals && `max ${edge.maxTraversals}`].filter(Boolean).join(" · ") || undefined,
    markerEnd: { type: MarkerType.ArrowClosed },
    ...(invalid?.edges.has(edge.id) && { className: "edge-invalid", markerEnd: INVALID_MARKER }),
    animated: edge.maxTraversals !== undefined,
  }))

  return { nodes, edges }
}
