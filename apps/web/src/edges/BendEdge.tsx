import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, SmoothStepEdge, useReactFlow, type EdgeProps } from "@xyflow/react"
import { createContext, useContext, type PointerEvent as ReactPointerEvent } from "react"
import { BEND_RADIUS, bendPath, type Point } from "./bendPath.ts"
import type { EdgeData } from "../lib/toFlow.ts"
import { chipAt } from "./limitChip.ts"
import { LimitChip } from "./LimitChip.tsx"
import { dragPosition, pointDrag, removePoint } from "./pointDrag.ts"

// A context, not edge data, so toggling snap doesn't rebuild every edge.
export type EdgeEditing = {
  // The Snap toggle; Alt comes from each move's event, as a drag can outlive the handle it started on.
  snapOn: boolean
  // `dragging` joins the change to the drag's undo step; endGroup closes it on release.
  setPoints(id: string, points: Point[], dragging?: boolean): void
  endGroup(): void
}

export const EdgeEditingContext = createContext<EdgeEditing | undefined>(undefined)

// A ◦ inserts a bend point at `insertAt` in the edge's points.
export type Midpoint = Point & { insertAt: number }

// The ● and ◦ handles of a selected edge; HTML over the canvas, so they stay one size at any zoom and take pointer events.
export function BendHandles({ id, points, midpoints }: { id: string; points: readonly Point[]; midpoints: readonly Midpoint[] }) {
  const editing = useContext(EdgeEditingContext)
  const { screenToFlowPosition } = useReactFlow()
  if (!editing) return null
  const { snapOn, setPoints, endGroup } = editing

  // Window listeners, so the drag carries on when a first bend redraws the edge as a bend edge and this component unmounts.
  function drag(e: ReactPointerEvent, index: number, insert: boolean) {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    const moveTo = pointDrag(points, index, insert)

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

  const place = (p: Point) => ({ transform: `translate(-50%, -50%) translate(${p.x}px, ${p.y}px)`, zIndex: 1001 })

  return (
    <EdgeLabelRenderer>
      {/* Bend handles take the select ring's colour, as their edge does while selected. */}
      {midpoints.map(m => (
        <div
          key={`mid-${m.insertAt}`}
          className="nodrag nopan pointer-events-auto absolute left-0 top-0 size-2.5 cursor-copy rounded-full border border-[color:var(--select-ring)] bg-base-100 hover:bg-[color:var(--select-ring)]"
          style={place(m)}
          onPointerDown={e => drag(e, m.insertAt, true)}
          title="Drag to add a bend point"
          aria-label="Add a bend point"
        />
      ))}
      {points.map((p, i) => (
        <div
          key={`point-${i}`}
          className="nodrag nopan pointer-events-auto absolute left-0 top-0 size-3.5 cursor-move rounded-full border-2 border-base-100 bg-[color:var(--select-ring)]"
          style={place(p)}
          onPointerDown={e => drag(e, i, false)}
          onDoubleClick={e => {
            e.stopPropagation()
            setPoints(id, removePoint(points, i))
          }}
          title="Drag to move; double-click to remove"
          aria-label="Bend point"
        />
      ))}
    </EdgeLabelRenderer>
  )
}

// An edge routed by hand: straight segments through its bend points, rounded at each corner.
export function BendEdge(props: EdgeProps) {
  const data = props.data as EdgeData | undefined
  const points = data?.points ?? []
  const { path, labelX, labelY, midpoints } = bendPath({ x: props.sourceX, y: props.sourceY }, { x: props.targetX, y: props.targetY }, points, BEND_RADIUS)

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
      {data?.limit && <LimitChip at={chipAt({ x: props.sourceX, y: props.sourceY }, props.sourcePosition, points[0])} limit={data.limit} kind={data.kind} />}
      {props.selected && <BendHandles id={props.id} points={points} midpoints={midpoints.map((m, i) => ({ ...m, insertAt: i }))} />}
    </>
  )
}

// React Flow's own smoothstep, its corners rounded by the pathOptions toFlow gives it, with a ◦ at its middle once selected so its first bend can be added.
export function SmoothBendableEdge(props: EdgeProps) {
  const [, x, y] = getSmoothStepPath(props)
  const data = props.data as EdgeData | undefined

  return (
    <>
      <SmoothStepEdge {...props} />
      {data?.limit && <LimitChip at={chipAt({ x: props.sourceX, y: props.sourceY }, props.sourcePosition)} limit={data.limit} kind={data.kind} />}
      {props.selected && <BendHandles id={props.id} points={[]} midpoints={[{ x, y, insertAt: 0 }]} />}
    </>
  )
}
