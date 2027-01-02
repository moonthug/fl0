import type { DiffState } from "./versions.ts"
import { MarkerType, type Edge, type Node } from "@xyflow/react"
import { IN_PORT, isSwitch, portsOf, RUN_SOURCE, type Flow, type FlowEdge, type FlowNode, type FlowNote, type PortKind, type SubflowOutput } from "@fl0/graph"
import { BEND_RADIUS } from "../edges/bendPath.ts"
import { backRoutes } from "../edges/backRoute.ts"
import type { Point } from "../edges/bendPath.ts"
import { runRoute, type RunRoute } from "../edges/runPath.ts"
import type { IssueTargets } from "./issues.ts"
import { estimatedSize, type Size } from "./layout.ts"
import { handleAt } from "../nodes/handles.ts"
import { rise } from "../nodes/shapes.ts"
import { backHandle, drawnPort, NO_TOP, noSide } from "./ports.ts"
import type { NodeRunState } from "./runOverlay.ts"

// `run` is the live Run's state for the node, laid on by withRun (runOverlay.ts) and never saved.
// `diff` is how the Node changed between two versions, laid on by the compare canvas.
// `limited` names the handles whose edge has a limit, so the port's name moves clear of the limit's chip.
// subflow marks a node of a Subflow, whose manual trigger reads as its inputs.
export type StepNode = Node<{ node: FlowNode; invalid: boolean; run?: NodeRunState; limited?: string[]; untouched?: boolean; diff?: DiffState; subflow?: boolean }, "step">
// A Subflow's outputs, shown after its last node; drawn on the canvas only, never a node of the Flow.
export type OutputsNode = Node<{ outputs: SubflowOutput[] }, "outputs">
export const OUTPUTS_ID = "__outputs"

const OUTPUTS_GAP = 80

// The Outputs card of a Subflow, right of its rightmost node; none for a Flow.
export function outputsCard(flow: Flow, sizeOf: (n: FlowNode) => Size = estimatedSize): OutputsNode | undefined {
  if (flow.kind !== "subflow") return undefined
  const last = flow.nodes.reduce<FlowNode | undefined>((far, n) => (!far || n.x + sizeOf(n).width > far.x + sizeOf(far).width ? n : far), undefined)
  const position = last ? { x: last.x + sizeOf(last).width + OUTPUTS_GAP, y: last.y } : { x: 0, y: 0 }

  return { id: OUTPUTS_ID, type: "outputs", position, data: { outputs: flow.outputs ?? [] }, draggable: false, selectable: false, deletable: false, connectable: false }
}
// The marker the run's failure edge leaves from: not a node of the Flow, so it can't be moved, selected or deleted.
export type RunNode = Node<Record<string, never>, "run">
// A note of the Flow, drawn behind its Nodes; its id is prefixed so it can't clash with a Node's.
export type NoteNode = Node<{ note: FlowNote; readOnly?: boolean }, "note">
export type CanvasNode = StepNode | RunNode | OutputsNode | NoteNode

export const NOTE_PREFIX = "note:"
export const noteNodeId = (id: string) => `${NOTE_PREFIX}${id}`
export const noteIdOf = (canvasId: string): string | undefined => (canvasId.startsWith(NOTE_PREFIX) ? canvasId.slice(NOTE_PREFIX.length) : undefined)

// React Flow adds 1000 to a selected node's zIndex, so this keeps a selected note below Edges (0) and Nodes too.
const NOTE_Z = -1001

export function noteNode(note: FlowNote, readOnly = false): NoteNode {
  const { x, y, width, height } = note

  return {
    id: noteNodeId(note.id), type: "note", position: { x, y }, width, height, style: { width, height }, zIndex: NOTE_Z, connectable: false,
    data: { note, ...(readOnly && { readOnly }) },
    ...(readOnly && { selectable: false, draggable: false, deletable: false, focusable: false }),
  }
}
// `still` keeps its dots in place, for one a Run didn't take.
// What an edge component reads: its bend points, its limit with the kind that colours the limit's chip, and a run edge's route.
export type EdgeData = { points?: { x: number; y: number }[]; limit?: number; kind?: PortKind | "failure"; route?: RunRoute; still?: boolean }

// How far below its trigger's bottom the run marker sits.
const RUN_GAP = 32

// In canvas pixels, so the head stays the same on a selected edge's thicker line; React Flow's head fills a quarter of the marker, so 32 draws it 8px long.
// SVG markers take a colour, not a class, so each of these restates a token from app.css: this one --edge.
export const ARROW = { type: MarkerType.ArrowClosed, width: 32, height: 32, markerUnits: "userSpaceOnUse", color: "#5a5a64" }
// --edge-taken, for an edge a Run took.
export const TAKEN_ARROW = { ...ARROW, color: "#c3c7ff" }
// --select-ring, for a selected edge.
export const SELECTED_ARROW = { ...ARROW, color: "#ececf1" }
// --state-fail, for an invalid edge.
const INVALID_MARKER = { ...ARROW, color: "#ff6b4e" }
// --state-fail, for the failure edge, which is also dashed; see .edge-failure in app.css.
const FAILURE_MARKER = INVALID_MARKER
// --state-wait, for a timeout edge, which has a clock-tick dash; see .edge-timeout in app.css.
const TIMEOUT_MARKER = { ...ARROW, color: "#f7e463" }

// `sizeOf` gives the drawn size where the canvas knows it, so a decision's no port faces its target's true centre.
export function toFlow(
  flow: Flow,
  invalid?: IssueTargets,
  sizeOf: (node: FlowNode) => Size = estimatedSize,
  { readOnly = false }: { readOnly?: boolean } = {},
): { nodes: CanvasNode[]; edges: Edge[] } {
  const byId = new Map(flow.nodes.map(n => [n.id, n]))
  // The run marker is no node of the Flow, so its edge never runs back.
  const runsBack = (from: string, to: string) => from !== RUN_SOURCE && (byId.get(to)?.x ?? 0) < (byId.get(from)?.x ?? 0)
  const topOf = (n: FlowNode) => n.y - rise(n)
  const centreY = (n: FlowNode) => topOf(n) + sizeOf(n).height / 2

  // Worked out from positions on every draw, so the no port follows its target as nodes move.
  const handles = (edge: FlowEdge): Pick<Edge, "sourceHandle" | "targetHandle"> => {
    // Every edge enters on the left, one that runs back and the run's failure edge included.
    const targetHandle = IN_PORT
    if (edge.from.node === RUN_SOURCE) return { targetHandle }
    const from = byId.get(edge.from.node)
    const port = drawnPort(edge, flow)
    const back = runsBack(edge.from.node, edge.to.node)
    if (!from || port === undefined) return { targetHandle }
    if (from.type === "decision" && !isSwitch(from) && port === "no" && edge.from.node !== edge.to.node) {
      const to = byId.get(edge.to.node)
      // A no target in the decision's own column sits above or below it, even when snapping has nudged it left.
      const noLoop = back && to !== undefined && to.x + sizeOf(to).width / 2 < from.x
      if (noLoop || !to) return { sourceHandle: "no", targetHandle }

      return { sourceHandle: noSide(centreY(from), centreY(to)) === "top" ? NO_TOP : "no", targetHandle }
    }
    return { sourceHandle: back ? backHandle(from, port) : port, targetHandle }
  }

  const limited = new Map<string, string[]>()
  for (const edge of flow.edges) {
    const handle = edge.maxTraversals ? handles(edge).sourceHandle : undefined
    if (handle) limited.set(edge.from.node, [...(limited.get(edge.from.node) ?? []), handle])
  }

  const steps: StepNode[] = flow.nodes.map(node => ({
    id: node.id,
    type: "step",
    position: { x: node.x, y: topOf(node) },
    data: { node, invalid: invalid?.nodes.has(node.id) ?? false, ...(flow.kind === "subflow" && { subflow: true }), ...(limited.has(node.id) && { limited: limited.get(node.id) }) },
  }))
  const marker = flow.nodes.length ? runMarker(flow, sizeOf) : undefined
  // First, so React Flow draws them before the Nodes they sit behind.
  const notes = (flow.notes ?? []).map(n => noteNode(n, readOnly))
  const nodes: CanvasNode[] = [...notes, ...steps, ...(marker ? [marker] : [])]

  // Under the Nodes it passes, as a line straight from the marker would cut through the ones beside the trigger.
  const routeOf = (edge: FlowEdge): RunRoute | undefined => {
    const to = byId.get(edge.to.node)
    if (edge.from.node !== RUN_SOURCE || !marker || !to) return undefined
    const looped = new Set(flow.edges.filter(e => e.from.node === e.to.node).map(e => e.from.node))
    const boxes = new Map(flow.nodes.map(n => [n.id, { x: n.x, y: topOf(n), ...sizeOf(n), loop: looped.has(n.id) }]))

    return runRoute(marker.position, boxes.get(to.id)!, [...boxes.values()], Math.max(...[...rounds.values()].flat().map(p => p.y)))
  }

  // A switch's edges that run back would cut through its card and lie on top of each other, so they are given a way round; moved by hand, they keep that.
  const rounds = new Map<string, Point[]>()
  const boxOf = (n: FlowNode) => ({ x: n.x, y: topOf(n), ...sizeOf(n) })
  for (const node of flow.nodes.filter(isSwitch)) {
    const order = portsOf(node).map(p => p.id)
    const back = flow.edges
      .filter(e => e.from.node === node.id && !e.points?.length && byId.has(e.to.node) && runsBack(e.from.node, e.to.node))
      .sort((a, b) => order.indexOf(drawnPort(a, flow)!) - order.indexOf(drawnPort(b, flow)!))
    if (!back.length) continue
    const routes = backRoutes(boxOf(node), back.map(e => ({ y: handleAt(node, drawnPort(e, flow)!).y, to: boxOf(byId.get(e.to.node)!) })), flow.nodes.map(boxOf))
    back.forEach((e, i) => rounds.set(e.id, routes[i]!))
  }
  const pointsOf = (edge: FlowEdge) => (edge.points?.length ? edge.points : rounds.get(edge.id))

  // The run's one port is out by kind, but its edge is the failure path; every other edge is styled by its port's kind.
  const kindOf = (edge: FlowEdge): PortKind | "failure" | undefined => {
    if (edge.from.node === RUN_SOURCE) return "failure"
    const from = byId.get(edge.from.node)
    const port = drawnPort(edge, flow)

    return from && portsOf(from).find(p => p.id === port)?.kind
  }

  // The port's name sits by its handle, so an edge label saying it again is left off.
  const repeatsPort = (edge: FlowEdge): boolean => {
    const from = byId.get(edge.from.node)
    const port = drawnPort(edge, flow)
    const name = from && portsOf(from).find(p => p.id === port)?.label
    const label = edge.label?.toLowerCase()

    return label !== undefined && (label === name?.toLowerCase() || label === port?.toLowerCase())
  }

  // A limit is drawn as a chip by the source (see LimitChip), in the edge's colour, so it needs the kind too.
  const edgeData = (edge: FlowEdge, route: RunRoute | undefined): EdgeData => ({
    ...(pointsOf(edge) && { points: pointsOf(edge) }),
    ...(edge.maxTraversals && { limit: edge.maxTraversals, kind: kindOf(edge) ?? "out" }),
    ...(route && { route }),
  })

  const edges: Edge[] = flow.edges.map((edge): Edge => {
    const route = edge.points?.length ? undefined : routeOf(edge)
    // Bend points win over all; a self-loop routes under its node (see LoopEdge), so its label clears the node's title.
    const type = pointsOf(edge) ? "bend" : route ? "run" : edge.from.node === edge.to.node ? "loop" : "smoothstep"

    return {
      id: edge.id,
      source: edge.from.node,
      target: edge.to.node,
      // Backward edges (retry loops) leave underneath, so they don't sit on top of the forward edge.
      ...handles(edge),
      type,
      // Loop, bend and run edges round their own corners, by the same radius.
      ...(type === "smoothstep" && { pathOptions: { borderRadius: BEND_RADIUS } }),
      ...(pointsOf(edge) || edge.maxTraversals || route ? { data: edgeData(edge, route) } : {}),
      label: repeatsPort(edge) ? undefined : edge.label || undefined,
      markerEnd: ARROW,
      ...(kindOf(edge) === "failure" && { className: "edge-failure", markerEnd: FAILURE_MARKER }),
      ...(kindOf(edge) === "timeout" && { className: "edge-timeout", markerEnd: TIMEOUT_MARKER }),
      ...(invalid?.edges.has(edge.id) && { className: `${kindClass(kindOf(edge))}edge-invalid`, markerEnd: INVALID_MARKER }),
    }
  })

  return { nodes, edges }
}

// Full class strings, so Tailwind and app.css see them whole.
function kindClass(kind: PortKind | "failure" | undefined): string {
  if (kind === "failure") return "edge-failure "

  return kind === "timeout" ? "edge-timeout " : ""
}

// Docked under the leftmost trigger, where a Run starts, so it never floats below the Flow; a Flow without one takes its leftmost node.
function runMarker(flow: Flow, sizeOf: (node: FlowNode) => Size): RunNode {
  const triggers = flow.nodes.filter(n => n.type === "trigger")
  // The lowest of the leftmost, so a trigger stacked under the dock never sits in the failure Edge's drop.
  const dock = (triggers.length ? triggers : flow.nodes).reduce((a, b) => (b.x < a.x || (b.x === a.x && b.y > a.y) ? b : a))

  return { id: RUN_SOURCE, type: "run", position: { x: dock.x, y: dock.y - rise(dock) + sizeOf(dock).height + RUN_GAP }, data: {}, draggable: false, selectable: false, deletable: false }
}
