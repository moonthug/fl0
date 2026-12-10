import { MarkerType, type Edge, type Node } from "@xyflow/react"
import { isFailure, isTimeout, RUN_SOURCE, type Flow, type FlowEdge, type FlowNode } from "@fl0/graph"
import { NO_BOTTOM, NO_TOP, YES, isNoEdge, noSide } from "./decisionPorts.ts"
import type { IssueTargets } from "./issues.ts"
import { estimatedSize, type Size } from "./layout.ts"
import { TIMEOUT } from "./timeoutPort.ts"

export type StepNode = Node<{ node: FlowNode; invalid: boolean }, "step">
// The marker the run's failure edge leaves from: not a node of the Flow, so it can't be moved, selected or deleted.
export type RunNode = Node<Record<string, never>, "run">
export type CanvasNode = StepNode | RunNode

// How far below the lowest node's top the run marker sits: past a node's height and the retry loops drawn under it.
const RUN_GAP = 160

// SVG markers take a colour, not a class, so this is the theme's --color-error written out.
const INVALID_MARKER = { type: MarkerType.ArrowClosed, color: "#ff6b4e" }
// A failure edge is drawn dashed in the same error colour; see .edge-failure in app.css.
const FAILURE_MARKER = INVALID_MARKER
// A timeout edge is drawn in the theme's --color-warning, with a clock-tick dash; see .edge-timeout in app.css.
const TIMEOUT_MARKER = { type: MarkerType.ArrowClosed, color: "#f7e463" }

// `sizeOf` gives the drawn size where the canvas knows it, so a decision's no port faces its target's true centre.
export function toFlow(
  flow: Flow,
  invalid?: IssueTargets,
  sizeOf: (node: FlowNode) => Size = estimatedSize,
): { nodes: CanvasNode[]; edges: Edge[] } {
  const byId = new Map(flow.nodes.map(n => [n.id, n]))
  // The run marker sits under the leftmost node, so its edge never runs back.
  const runsBack = (from: string, to: string) => from !== RUN_SOURCE && (byId.get(to)?.x ?? 0) < (byId.get(from)?.x ?? 0)
  const centreY = (n: FlowNode) => n.y + sizeOf(n).height / 2

  // Worked out from positions on every draw, so the no port follows its target as nodes move.
  const handles = (edge: FlowEdge): Pick<Edge, "sourceHandle" | "targetHandle"> => {
    // The run's edge comes up from under the Flow, so it crosses no node and shares no path with another edge.
    if (edge.from === RUN_SOURCE) return { targetHandle: "loop-in" }
    const from = byId.get(edge.from)
    const back = runsBack(edge.from, edge.to)
    const loop = back ? { targetHandle: "loop-in" } : {}
    if (from?.type === "human" && isTimeout(edge)) return { sourceHandle: TIMEOUT, ...loop }
    if (from?.type !== "decision" || edge.from === edge.to) return back ? { sourceHandle: "loop-out", ...loop } : {}
    if (!isNoEdge(edge)) return { sourceHandle: back ? "loop-out" : YES, ...loop }
    const to = byId.get(edge.to)
    // A no target in the decision's own column sits above or below it, even when snapping has nudged it left.
    const noLoop = back && to !== undefined && to.x + sizeOf(to).width / 2 < from.x
    if (noLoop || !to) return { sourceHandle: NO_BOTTOM, ...(noLoop && { targetHandle: "loop-in" }) }

    return { sourceHandle: noSide(centreY(from), centreY(to)) === "top" ? NO_TOP : NO_BOTTOM }
  }

  const steps: StepNode[] = flow.nodes.map(node => ({
    id: node.id,
    type: "step",
    position: { x: node.x, y: node.y },
    data: { node, invalid: invalid?.nodes.has(node.id) ?? false },
  }))
  const nodes: CanvasNode[] = flow.nodes.length ? [...steps, runMarker(flow)] : steps

  const edges: Edge[] = flow.edges.map(edge => ({
    id: edge.id,
    source: edge.from,
    target: edge.to,
    // Backward edges (retry loops) leave and enter underneath, so they don't sit on top of the forward edge.
    ...handles(edge),
    // Bend points win over both; a self-loop routes under its node (see LoopEdge), so its label clears the node's title.
    type: edge.points?.length ? "bend" : edge.from === edge.to ? "loop" : "smoothstep",
    ...(edge.points?.length && { data: { points: edge.points } }),
    label: [edge.label, edge.maxTraversals && `max ${edge.maxTraversals}`].filter(Boolean).join(" · ") || undefined,
    markerEnd: { type: MarkerType.ArrowClosed },
    ...(isFailure(edge) && { className: "edge-failure", markerEnd: FAILURE_MARKER }),
    ...(isTimeout(edge) && { className: "edge-timeout", markerEnd: TIMEOUT_MARKER }),
    ...(invalid?.edges.has(edge.id) && { className: `${kindClass(edge)}edge-invalid`, markerEnd: INVALID_MARKER }),
    animated: edge.maxTraversals !== undefined,
  }))

  return { nodes, edges }
}

// Full class strings, so Tailwind and app.css see them whole.
function kindClass(edge: FlowEdge): string {
  if (isFailure(edge)) return "edge-failure "

  return isTimeout(edge) ? "edge-timeout " : ""
}

// Under the Flow's bottom-left corner, so its edge runs below every node and enters its target from beneath.
function runMarker(flow: Flow): RunNode {
  const left = Math.min(...flow.nodes.map(n => n.x))
  const bottom = Math.max(...flow.nodes.map(n => n.y))

  return { id: RUN_SOURCE, type: "run", position: { x: left, y: bottom + RUN_GAP }, data: {}, draggable: false, selectable: false, deletable: false }
}
