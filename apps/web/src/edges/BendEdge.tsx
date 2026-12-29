import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, SmoothStepEdge, useReactFlow, useViewport, useViewportStore, type EdgeProps } from "@xyflow/react"
import { createContext, useContext, type PointerEvent as ReactPointerEvent } from "react"
import { BEND_RADIUS, bendPath, type Point } from "./bendPath.ts"
import { isHorizontal, middleInView, smoothCorners, squared, stretch } from "./corners.ts"
import type { EdgeData } from "../lib/toFlow.ts"
import { EdgeFlow } from "./EdgeFlow.tsx"
import { chipAt } from "./limitChip.ts"
import { LimitChip } from "./LimitChip.tsx"
import { dragPosition } from "./dragPosition.ts"

// A context, not edge data, so toggling snap doesn't rebuild every edge.
export type EdgeEditing = {
  // The Snap toggle; Alt comes from each move's event, as a drag can outlive the handle it started on.
  snapOn: boolean
  // `dragging` joins the change to the drag's undo step; endGroup closes it on release.
  setPoints(id: string, points: Point[], dragging?: boolean): void
  endGroup(): void
}

export const EdgeEditingContext = createContext<EdgeEditing | undefined>(undefined)

// Shorter than this, a stretch has no room for a handle of its own.
const MIN_STRETCH = 24
// Handles grow as the canvas zooms out, so they can still be grabbed on a long Flow, up to this.
const MAX_GROWTH = 4

// A selected edge's handles, over the canvas so they take pointer events: a bar on each stretch, which drags it sideways.
// `line` is the edge as drawn, its ends included; `routed` when it was moved by hand or by Tidy, so it can go back to its own route.
export function StretchHandles({ id, line, routed = false }: { id: string; line: readonly Point[]; routed?: boolean }) {
  const editing = useContext(EdgeEditingContext)
  const { screenToFlowPosition } = useReactFlow()
  const { x, y, zoom } = useViewport()
  const width = useViewportStore(s => s.width)
  const height = useViewportStore(s => s.height)
  if (!editing) return null
  const { snapOn, setPoints, endGroup } = editing

  // Window listeners, so the drag carries on when a first bend redraws the edge as a bend edge and this component unmounts.
  function drag(e: ReactPointerEvent, moveTo: (p: Point) => Point[]) {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()

    const move = (ev: PointerEvent) => {
      const p = dragPosition(screenToFlowPosition({ x: ev.clientX, y: ev.clientY }), snapOn, ev.altKey)
      setPoints(id, moveTo(p), true)
    }
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      endGroup()
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
  }

  const growth = Math.min(MAX_GROWTH, Math.max(1, 1 / zoom))
  const place = (p: Point) => ({ transform: `translate(-50%, -50%) translate(${p.x}px, ${p.y}px) scale(${growth})`, zIndex: 1001 })
  const from = { x: -x / zoom, y: -y / zoom }
  const to = { x: from.x + width / zoom, y: from.y + height / zoom }
  const stretches = line.slice(1).map((b, i) => {
    const a = line[i]!
    return { index: i, middle: middleInView(a, b, from, to), length: Math.hypot(b.x - a.x, b.y - a.y), flat: isHorizontal(a, b) }
  }).filter(s => s.length >= MIN_STRETCH)

  return (
    <EdgeLabelRenderer>
      {/* Handles take the select ring's colour, as their edge does while selected. */}
      {stretches.map(({ index, middle, flat }) => (
        <div
          key={index}
          data-keeps-hover
          className={`nodrag nopan pointer-events-auto absolute left-0 top-0 rounded-full border border-base-100 bg-[color:var(--select-ring)] before:absolute before:-inset-1.5 before:content-[''] ${flat ? "h-2 w-5 cursor-ns-resize" : "h-5 w-2 cursor-ew-resize"}`}
          style={place(middle)}
          onPointerDown={e => drag(e, stretch(line, index))}
          onDoubleClick={e => {
            e.stopPropagation()
            if (routed) setPoints(id, [])
          }}
          title={routed ? "Drag to move this line; double-click to route the edge automatically again" : "Drag to move this line"}
          aria-label={flat ? "Move this line up or down" : "Move this line left or right"}
        />
      ))}
    </EdgeLabelRenderer>
  )
}

// An edge routed by hand or by Tidy: through its bend points with square turns, rounded at each corner, whatever has moved since.
export function BendEdge(props: EdgeProps) {
  const data = props.data as EdgeData | undefined
  const [source, target] = [{ x: props.sourceX, y: props.sourceY, side: props.sourcePosition }, { x: props.targetX, y: props.targetY, side: props.targetPosition }]
  const line = squared(source, data?.points ?? [], target)
  const points = line.slice(1, -1)
  const { path, labelX, labelY } = bendPath(source, target, points, BEND_RADIUS)

  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        labelX={labelX}
        labelY={labelY}
        label={props.label}
        labelStyle={props.labelStyle}
        labelShowBg={props.labelShowBg}
        labelBgStyle={props.labelBgStyle}
        labelBgPadding={props.labelBgPadding}
        labelBgBorderRadius={props.labelBgBorderRadius}
        style={props.style}
        markerEnd={props.markerEnd}
        markerStart={props.markerStart}
        interactionWidth={props.interactionWidth}
      />
      <EdgeFlow line={line} label={props.label} labelX={labelX} labelY={labelY} still={data?.still} />
      {data?.limit && <LimitChip at={chipAt(source, props.sourcePosition, points[0])} limit={data.limit} kind={data.kind} />}
      {props.selected && <StretchHandles id={props.id} line={line} routed />}
    </>
  )
}

// React Flow's own smoothstep, its corners rounded by the pathOptions toFlow gives it, with a bar on each stretch once selected, so it can be moved.
export function SmoothBendableEdge(props: EdgeProps) {
  const data = props.data as EdgeData | undefined
  const line = smoothCorners({ x: props.sourceX, y: props.sourceY, side: props.sourcePosition }, { x: props.targetX, y: props.targetY, side: props.targetPosition })
  const [, labelX, labelY] = getSmoothStepPath(props)

  return (
    <>
      <SmoothStepEdge {...props} />
      <EdgeFlow line={line} label={props.label} labelX={labelX} labelY={labelY} still={data?.still} />
      {data?.limit && <LimitChip at={chipAt({ x: props.sourceX, y: props.sourceY }, props.sourcePosition)} limit={data.limit} kind={data.kind} />}
      {props.selected && <StretchHandles id={props.id} line={line} />}
    </>
  )
}
