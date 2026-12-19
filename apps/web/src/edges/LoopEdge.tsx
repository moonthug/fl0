import { BaseEdge, Position, useInternalNode, type EdgeProps } from "@xyflow/react"
import type { EdgeData } from "../lib/toFlow.ts"
import { BendHandles } from "./BendEdge.tsx"
import { chipAt } from "./limitChip.ts"
import { LimitChip } from "./LimitChip.tsx"
import { loopPath } from "./loopPath.ts"

// An edge from a node back to itself; the default edges would draw it, and its label, across the node.
export function LoopEdge({ source, sourceX, sourceY, targetX, targetY, ...props }: EdgeProps) {
  const node = useInternalNode(source)
  const data = props.data as EdgeData | undefined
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
      {/* A loop always leaves rightwards first (see loopPath). */}
      {data?.limit && <LimitChip at={chipAt({ x: sourceX, y: sourceY }, Position.Right)} limit={data.limit} kind={data.kind} />}
      {/* The ◦ sits under the node, where the loop's label is, so its first bend can be added. */}
      {props.selected && <BendHandles id={props.id} points={[]} midpoints={[{ x: labelX, y: labelY, insertAt: 0 }]} />}
    </>
  )
}
