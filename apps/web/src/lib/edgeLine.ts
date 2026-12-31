import { Position, type Edge } from "@xyflow/react"
import type { FlowNode } from "@fl0/graph"
import type { Point } from "../edges/bendPath.ts"
import { smoothCorners, squared } from "../edges/corners.ts"
import { loopPoints } from "../edges/loopPath.ts"
import { runPoints } from "../edges/runPath.ts"
import { handleAt } from "../nodes/handles.ts"
import { nodeSize, rise, type Size } from "../nodes/shapes.ts"
import type { EdgeData } from "./toFlow.ts"

// An edge's line as the canvas draws it, its ends included, worked out from its two Nodes.
export function lineOf(edge: Edge, from: FlowNode, to: FlowNode, sizeOf: (node: FlowNode) => Size = nodeSize): Point[] {
  const [source, target] = [handleAt(from, edge.sourceHandle!), handleAt(to, edge.targetHandle!)]
  const points = (edge.data as EdgeData | undefined)?.points
  if (points) return squared(source, points, target)
  if (edge.type !== "loop") return smoothCorners(source, target)

  return [source, ...loopPoints(source, target, from.y - rise(from) + sizeOf(from).height), target]
}

// The same for the run's failure edge, which leaves the run marker, no Node of the Flow.
export function runLineOf(edge: Edge, marker: Point, to: FlowNode): Point[] {
  const { points, route } = (edge.data ?? {}) as EdgeData
  const target = handleAt(to, edge.targetHandle!)

  if (points) return squared({ ...marker, side: Position.Right }, points, target)

  return [marker, ...(route ? runPoints(marker, target, route) : []), target]
}
