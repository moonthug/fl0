import { BaseEdge, type EdgeProps } from "@xyflow/react"
import { StretchHandles } from "./BendEdge.tsx"
import { EdgeFlow } from "./EdgeFlow.tsx"
import { runPath, runPoints, type RunRoute } from "./runPath.ts"

// The run's failure edge: a straight line from the marker under the trigger would cut through the Nodes beside it.
export function RunEdge(props: EdgeProps) {
  const route = props.data?.route as RunRoute
  const [source, target] = [{ x: props.sourceX, y: props.sourceY }, { x: props.targetX, y: props.targetY }]
  const { path, labelX, labelY } = runPath(source, target, route)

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
      <EdgeFlow line={[source, ...runPoints(source, target, route), target]} label={props.label} labelX={labelX} labelY={labelY} />
      {props.selected && <StretchHandles id={props.id} line={[source, ...runPoints(source, target, route), target]} />}
    </>
  )
}
