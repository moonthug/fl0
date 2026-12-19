import { BEND_RADIUS, bendPath } from "./bendPath.ts"

// How far a self-loop runs out from the node's sides and below its bottom edge.
export const LOOP_REACH = 24
export const LOOP_DROP = 36

export type LoopPath = { path: string; labelX: number; labelY: number }

// Out of the right handle, down under the node, back up into the left handle, so the label sits below the node.
export function loopPath(source: { x: number; y: number }, target: { x: number; y: number }, bottom: number, radius = BEND_RADIUS): LoopPath {
  const right = source.x + LOOP_REACH
  const left = target.x - LOOP_REACH
  const below = bottom + LOOP_DROP

  return {
    // Through its four corners, so they round as a bend Edge's do.
    path: bendPath(source, target, [{ x: right, y: source.y }, { x: right, y: below }, { x: left, y: below }, { x: left, y: target.y }], radius).path,
    labelX: (right + left) / 2,
    labelY: below,
  }
}
