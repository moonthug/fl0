import { dropPosition, snapping } from "../lib/grid.ts"
import type { Point } from "./bendPath.ts"

// Alt is read from each move's own event, so it counts mid-drag even after the edge has redrawn as another type.
export function dragPosition(p: Point, snapOn: boolean, altKey: boolean): Point {
  return dropPosition(p, snapping(snapOn, altKey))
}
