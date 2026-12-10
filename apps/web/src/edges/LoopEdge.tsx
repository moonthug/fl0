import { BaseEdge, useInternalNode, type EdgeProps } from "@xyflow/react"
import { BendHandles } from "./BendEdge.tsx"
import { loopPath } from "./loopPath.ts"

// An edge from a node back to itself; the default edges would draw it, and its label, across the node.
export function LoopEdge({ source, sourceX, sourceY, targetX, targetY, ...props }: EdgeProps) {
  const node = useInternalNode(source)
  const bottom = (node?.internals.positionAbsolute.y ?? sourceY) + (node?.measured.height ?? 0)
  const { path, labelX, labelY } = loopPath({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, bottom)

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
      {/* The ◦ sits under the node, where the loop's label is, so its first bend can be added. */}
      {props.selected && <BendHandles id={props.id} points={[]} midpoints={[{ x: labelX, y: labelY, insertAt: 0 }]} />}
    </>
  )
}
