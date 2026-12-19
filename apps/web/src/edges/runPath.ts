import { BEND_RADIUS, bendPath, type Point } from "./bendPath.ts"
import { LOOP_DROP } from "./loopPath.ts"

// `loop` when the Node has a self-loop, whose drop under it the Edge must pass beneath.
export type Box = { x: number; y: number; width: number; height: number; loop?: boolean }

// How low the failure Edge runs, under the Flow's lowest Node, and the column and height it goes round by when a Node sits under its target.
export type RunRoute = { below: number; riseX?: number; hopY?: number }

// How far right of the run marker the Edge drops, and how far it keeps under the Nodes it passes (and their self-loops).
export const RUN_REACH = 16
export const RUN_CLEAR = 24
// The marker's drawn height, near enough to keep the Edge's run below it.
const MARKER_HEIGHT = 24

// Along the bottom of the whole Flow, so the Edge crosses none of its Nodes and never threads between its rows.
export function runRoute(marker: Point, target: Box, nodes: readonly Box[]): RunRoute {
  const below = Math.max(marker.y + MARKER_HEIGHT, ...nodes.map(n => n.y + n.height + (n.loop ? LOOP_DROP : 0))) + RUN_CLEAR
  const hopY = target.y + target.height + RUN_CLEAR / 2
  const others = nodes.filter(n => n !== target)
  const pad = RUN_CLEAR / 2
  // The Nodes a rise up column `x` from the run below to `top` would cross, or brush past.
  const inColumn = (x: number, top: number) => others.filter(n => x > n.x - pad && x < n.x + n.width + pad && n.y < below && n.y + n.height > top)

  const middle = target.x + target.width / 2
  if (!inColumn(middle, target.y + target.height).length) return { below }

  // The Nodes the hop from column `x` across to the target's middle would cross, or brush past.
  const inHop = (x: number) =>
    others.filter(n => n.x - pad < Math.max(x, middle) && n.x + n.width + pad > Math.min(x, middle) && n.y - pad < hopY && n.y + n.height + pad > hopY)

  // A clear column on one side: each pass steps past what stood in the way, giving up once the hop itself is blocked.
  const side = (dir: -1 | 1) => {
    const edge = (n: Box) => (dir < 0 ? n.x - RUN_CLEAR : n.x + n.width + RUN_CLEAR)
    const pick = (ns: Box[]) => (dir < 0 ? Math.min(...ns.map(edge)) : Math.max(...ns.map(edge)))
    let x = pick([target, ...inColumn(middle, target.y + target.height)])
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

  return { below, riseX, hopY }
}

export type RunPath = { path: string; labelX: number; labelY: number }

// Out of the marker, straight down beside it, along under the Flow's lowest Node and up into the target from beneath.
export function runPath(source: Point, target: Point, route: RunRoute, radius = BEND_RADIUS): RunPath {
  const dropX = source.x + RUN_REACH
  const { below, riseX, hopY } = route
  const round = riseX !== undefined && hopY !== undefined
  const rise = round ? [{ x: riseX, y: below }, { x: riseX, y: hopY }, { x: target.x, y: hopY }] : [{ x: target.x, y: below }]
  const points = [{ x: dropX, y: source.y }, { x: dropX, y: below }, ...rise]

  // The label sits on the long run under the Flow, wherever the corners fall.
  return { path: bendPath(source, target, points, radius).path, labelX: (dropX + rise[0]!.x) / 2, labelY: below }
}
