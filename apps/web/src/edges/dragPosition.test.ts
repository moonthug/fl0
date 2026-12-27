import { expect, it } from "vitest"
import { dragPosition } from "./dragPosition.ts"

it("snaps to the grid, places freely while Alt is held at that move, and never snaps with snapping off", () => {
  const p = { x: 103.4, y: 25.6 }

  expect(dragPosition(p, true, false)).toEqual({ x: 96, y: 32 })
  expect(dragPosition(p, true, true)).toEqual({ x: 103, y: 26 })
  expect(dragPosition(p, false, false)).toEqual({ x: 103, y: 26 })
})
