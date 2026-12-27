import { BEND_RADIUS, bendPath, type Point } from "./bendPath.ts"

// How far a self-loop runs out from the node's sides and below its bottom edge.
export const LOOP_REACH = 24
export const LOOP_DROP = 36

export type LoopPath = { path: string; labelX: number; labelY: number }

// Out of the right handle, down under the node, back up into the left handle, so the label sits below the node.
export function loopPath(source: Point, target: Point, bottom: number, radius = BEND_RADIUS): LoopPath {
  const points = loopPoints(source, target, bottom)

  return {
    // Through its four corners, so they round as a bend Edge's do.
    path: bendPath(source, target, points, radius).path,
    labelX: (points[0]!.x + points[2]!.x) / 2,
    labelY: points[1]!.y,
  }
}

export function loopPoints(source: Point, target: Point, bottom: number): Point[] {
  const right = source.x + LOOP_REACH
  const left = target.x - LOOP_REACH
  const below = bottom + LOOP_DROP

  return [{ x: right, y: source.y }, { x: right, y: below }, { x: left, y: below }, { x: left, y: target.y }]
}
