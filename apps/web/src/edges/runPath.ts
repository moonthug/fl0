import { BEND_RADIUS, bendPath, type Point } from "./bendPath.ts"
import { LOOP_DROP } from "./loopPath.ts"

// `loop` when the Node has a self-loop, whose drop under it the Edge must pass beneath.
export type Box = { x: number; y: number; width: number; height: number; loop?: boolean }

// How low the failure Edge runs, under the Flow's lowest Node, the column left of its target it comes up by, and the column and height it goes round by when a Node stands in that one.
// `dropX` only when a Node stands in the column beside the marker, so the drop steps right of it.
export type RunRoute = { below: number; dropX?: number; inX: number; riseX?: number; hopY?: number }

// How far right of the run marker the Edge drops, and how far it keeps under the Nodes it passes (and their self-loops).
export const RUN_REACH = 16
export const RUN_CLEAR = 24
// The marker's drawn height, near enough to keep the Edge's run below it.
const MARKER_HEIGHT = 24
// The marker's drawn width, near enough to find the column its Edge drops down.
const MARKER_WIDTH = 80

// `floor` is the lowest line it must also pass beneath, such as a switch's way back.
// Along the bottom of the whole Flow, so the Edge crosses none of its Nodes and never threads between its rows.
export function runRoute(marker: Point, target: Box, nodes: readonly Box[], floor = -Infinity): RunRoute {
  const below = Math.max(marker.y + MARKER_HEIGHT, floor, ...nodes.map(n => n.y + n.height + (n.loop ? LOOP_DROP : 0))) + RUN_CLEAR
  const hopY = target.y + target.height + RUN_CLEAR / 2
  const others = nodes.filter(n => n !== target)
  const pad = RUN_CLEAR / 2
  // The Nodes a rise up column `x` from the run below to `top` would cross, or brush past.
  const inColumn = (x: number, top: number) => others.filter(n => x > n.x - pad && x < n.x + n.width + pad && n.y < below && n.y + n.height > top)

  // The drop beside the marker steps right of each Node between the marker and the run below.
  const inDrop = (x: number) => nodes.filter(n => x > n.x - pad && x < n.x + n.width + pad && n.y + n.height > marker.y && n.y < below)
  let dropX = marker.x + MARKER_WIDTH + RUN_REACH
  for (let i = 0, blockers = inDrop(dropX); blockers.length && i <= nodes.length; i++, blockers = inDrop(dropX)) dropX = Math.max(...blockers.map(n => n.x + n.width)) + RUN_CLEAR
  const drop = dropX === marker.x + MARKER_WIDTH + RUN_REACH ? {} : { dropX }

  const inX = target.x - RUN_CLEAR
  if (!inColumn(inX, target.y + target.height / 2).length) return { below, ...drop, inX }

  // The Nodes the hop from column `x` across to the target's own column would cross, or brush past.
  const inHop = (x: number) =>
    others.filter(n => n.x - pad < Math.max(x, inX) && n.x + n.width + pad > Math.min(x, inX) && n.y - pad < hopY && n.y + n.height + pad > hopY)

  // A clear column on one side: each pass steps past what stood in the way, giving up once the hop itself is blocked.
  const side = (dir: -1 | 1) => {
    const edge = (n: Box) => (dir < 0 ? n.x - RUN_CLEAR : n.x + n.width + RUN_CLEAR)
    const pick = (ns: Box[]) => (dir < 0 ? Math.min(...ns.map(edge)) : Math.max(...ns.map(edge)))
    let x = pick([target, ...inColumn(inX, target.y + target.height / 2)])
    for (let i = 0; i <= nodes.length; i++) {
      if (inHop(x).length) return undefined
      const blockers = inColumn(x, hopY)
      if (!blockers.length) return x
      x = pick(blockers)
    }
    return undefined
  }

  // Left first, as the run comes from the left; right when a Node blocks the hop there; left anyway when both are blocked.
  const riseX = side(-1) ?? side(1) ?? target.x - RUN_CLEAR

  return { below, ...drop, inX, riseX, hopY }
}

export type RunPath = { path: string; labelX: number; labelY: number }

// Out of the marker, straight down beside it, along under the Flow's lowest Node, up beside the target and into its left.
export function runPath(source: Point, target: Point, route: RunRoute, radius = BEND_RADIUS): RunPath {
  const points = runPoints(source, target, route)

  // The label sits on the long run under the Flow, wherever the corners fall.
  return { path: bendPath(source, target, points, radius).path, labelX: (points[1]!.x + points[2]!.x) / 2, labelY: route.below }
}

export function runPoints(source: Point, target: Point, route: RunRoute): Point[] {
  // Never left of the marker's handle, whatever runRoute took the marker's width to be.
  const dropX = Math.max(source.x + RUN_REACH, route.dropX ?? -Infinity)
  const { below, inX, riseX, hopY } = route
  const round = riseX !== undefined && hopY !== undefined
  const rise = round ? [{ x: riseX, y: below }, { x: riseX, y: hopY }, { x: inX, y: hopY }] : [{ x: inX, y: below }]

  return [{ x: dropX, y: source.y }, { x: dropX, y: below }, ...rise, { x: inX, y: target.y }]
}
