import { Position } from "@xyflow/react"
import { portsOf, type FlowNode } from "@fl0/graph"
import type { End } from "../edges/corners.ts"
import { NO_TOP } from "../lib/ports.ts"
import { nodeSize, rise, ROW, rowTop, shapeOf, sideInset, SIZE, TIMEOUT_AT } from "./shapes.ts"

// Where along the bottom a second way out sits, off the centre where the loop handles are; and how far across and down a diamond's loop handles are, halfway along its lower sides.
export const BRANCH_AT = 0.75
const LOOP_REACH = SIZE.decision.height / 4 / SIZE.decision.width
export const DIAMOND_LOOP = { out: 0.5 - LOOP_REACH, in: 0.5 + LOOP_REACH, down: 0.75 }

// Where a Node's handle is, as NodeCard draws it, from its top-left corner as drawn.
export function handleIn(node: FlowNode, handle: string): End {
  const { width, height } = nodeSize(node)
  const kind = shapeOf(node)
  const inset = sideInset(kind, { width, height })
  const bottom = (at: number, down = 1): End => ({ x: width * at, y: height * down, side: Position.Bottom })

  if (handle === "in") return { x: inset, y: height / 2, side: Position.Left }
  if (handle === "loop-out" || handle === "loop-in") {
    if (kind !== "decision") return bottom(0.5)

    return bottom(handle === "loop-out" ? DIAMOND_LOOP.out : DIAMOND_LOOP.in, DIAMOND_LOOP.down)
  }
  if (handle === NO_TOP) return { x: width / 2, y: 0, side: Position.Top }

  const ports = portsOf(node)
  const index = ports.findIndex(p => p.id === handle)
  if (kind === "switch") return { x: width, y: rowTop(node, Math.max(index, 0)) + ROW / 2, side: Position.Right }
  if (index <= 0) return { x: width - inset, y: height / 2, side: Position.Right }
  if (ports[index]!.kind === "timeout") return { x: width * TIMEOUT_AT, y: 0, side: Position.Top }

  return bottom(kind === "decision" ? 0.5 : BRANCH_AT)
}

// The same, on the canvas.
export function handleAt(node: FlowNode, handle: string): End {
  const { x, y, side } = handleIn(node, handle)

  return { x: node.x + x, y: node.y - rise(node) + y, side }
}
