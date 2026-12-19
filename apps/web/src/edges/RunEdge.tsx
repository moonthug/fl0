import { BaseEdge, type EdgeProps } from "@xyflow/react"
import { BendHandles } from "./BendEdge.tsx"
import { runPath, type RunRoute } from "./runPath.ts"

// The run's failure edge: a straight line from the marker under the trigger would cut through the Nodes beside it.
export function RunEdge(props: EdgeProps) {
  const route = props.data?.route as RunRoute
  const { path, labelX, labelY } = runPath({ x: props.sourceX, y: props.sourceY }, { x: props.targetX, y: props.targetY }, route)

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
      {/* The ◦ sits on the run under the Flow, where its label is, so its first bend can be added. */}
      {props.selected && <BendHandles id={props.id} points={[]} midpoints={[{ x: labelX, y: labelY, insertAt: 0 }]} />}
    </>
  )
}
