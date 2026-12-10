import { dropPosition, snapping } from "../lib/grid.ts"
import type { Point } from "./bendPath.ts"

// One drag of a bend point, called with each pointer position; from a ◦ (`insert`) the point is added at `index` on the first move.
export function pointDrag(points: readonly Point[], index: number, insert: boolean): (p: Point) => Point[] {
  const next = [...points]
  let added = !insert

  return p => {
    if (added) next[index] = p
    else {
      next.splice(index, 0, p)
      added = true
    }
    return [...next]
  }
}

export function removePoint(points: readonly Point[], index: number): Point[] {
  return points.filter((_, i) => i !== index)
}

// Alt is read from each move's own event, so it counts mid-drag even after the edge has redrawn as another type.
export function dragPosition(p: Point, snapOn: boolean, altKey: boolean): Point {
  return dropPosition(p, snapping(snapOn, altKey))
}
