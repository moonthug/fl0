import { BEND_RADIUS, bendPath, type Point } from "./bendPath.ts"
import { LOOP_DROP } from "./loopPath.ts"

// `loop` when the Node has a self-loop, whose drop under it the Edge must pass beneath.
export type Box = { x: number; y: number; width: number; height: number; loop?: boolean }

// How low the failure Edge runs, and the column and height it goes round by when a Node sits under its target.
export type RunRoute = { below: number; riseX?: number; hopY?: number }

// How far right of the run marker the Edge drops, and how far it keeps under the Nodes it passes (and their self-loops).
export const RUN_REACH = 16
export const RUN_CLEAR = 24
// The marker's drawn height, near enough to keep the Edge's run below it.
const MARKER_HEIGHT = 24

// Under the Nodes between the marker and the target, so the Edge crosses none of them and stays tucked against the Flow.
export function runRoute(marker: Point, target: Box, nodes: readonly Box[]): RunRoute {
  const passed = nodes.filter(n => n.x + n.width > marker.x && n.x < target.x + target.width)
  const below = Math.max(marker.y + MARKER_HEIGHT, ...passed.map(n => n.y + n.height + (n.loop ? LOOP_DROP : 0))) + RUN_CLEAR
  const hopY = target.y + target.height + RUN_CLEAR / 2
  const others = nodes.filter(n => n !== target)
  // The Nodes a rise up column `x` from the run below to `top` would cross, or brush past.
  const inColumn = (x: number, top: number) =>
    others.filter(n => x > n.x - RUN_CLEAR / 2 && x < n.x + n.width + RUN_CLEAR / 2 && n.y < below && n.y + n.height > top)

  let blockers = inColumn(target.x + target.width / 2, target.y + target.height)
  if (!blockers.length) return { below }

  let riseX = Math.min(target.x, ...blockers.map(n => n.x)) - RUN_CLEAR
  // Each pass moves left of what stood in the way, so it ends within one pass a Node.
  for (let i = 0; i < nodes.length; i++) {
    blockers = inColumn(riseX, hopY)
    if (!blockers.length) break
    riseX = Math.min(...blockers.map(n => n.x)) - RUN_CLEAR
  }

  return { below, riseX, hopY }
}

export type RunPath = { path: string; labelX: number; labelY: number }

// Out of the marker, down beside it, along under the Flow and up into the target from beneath.
export function runPath(source: Point, target: Point, route: RunRoute, radius = BEND_RADIUS): RunPath {
  const dropX = source.x + RUN_REACH
  const { below, riseX, hopY } = route
  const round = riseX !== undefined && hopY !== undefined
  const rise = round ? [{ x: riseX, y: below }, { x: riseX, y: hopY }, { x: target.x, y: hopY }] : [{ x: target.x, y: below }]
  const points = [{ x: dropX, y: source.y }, { x: dropX, y: below }, ...rise]

  // The label sits on the long run under the Flow, wherever the corners fall.
  return { path: bendPath(source, target, points, radius).path, labelX: (dropX + rise[0]!.x) / 2, labelY: below }
}
