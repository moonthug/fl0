import { GRID } from "../lib/grid.ts"
import type { Point } from "./bendPath.ts"
import { ENTRY } from "./corners.ts"
import type { Box } from "./runPath.ts"

// Past the limit's chip, which sits on the line just out of the row.
const REACH = 4 * GRID
// Kept clear of the Nodes the lines pass under.
const CLEAR = 2 * GRID

const gridDown = (y: number) => Math.ceil(y / GRID) * GRID

// The bend points of the edges that run back from a switch's rows, each `y` its row's: out past the limits, down, and back under every Node in the way, to come up left of the target.
// Each has a lane of its own, the top row's outermost, so none crosses another.
export function backRoutes(from: Box, rows: readonly { y: number; to: Box }[], nodes: readonly Box[]): Point[][] {
  const right = from.x + from.width + REACH
  const deep = GRID * (rows.length - 1)
  const left = Math.min(...rows.map(r => r.to.x - ENTRY))
  let top = gridDown(Math.max(from.y + from.height, ...rows.map(r => r.to.y + r.to.height)) + CLEAR)

  for (;;) {
    const inWay = nodes.filter(n => n.x < right + deep && n.x + n.width > left && n.y < top + deep + CLEAR / 2 && n.y + n.height > top - CLEAR / 2)
    if (!inWay.length) break
    top = gridDown(Math.max(...inWay.map(n => n.y + n.height)) + CLEAR)
  }

  return rows.map(({ y, to }, i) => {
    const lane = GRID * (rows.length - 1 - i)

    return [{ x: right + lane, y }, { x: right + lane, y: top + lane }, { x: to.x - ENTRY, y: top + lane }]
  })
}
