import { describe, expect, it } from "vitest"
import { dragPosition, pointDrag, removePoint } from "./pointDrag.ts"

const points = [{ x: 100, y: 0 }, { x: 100, y: 100 }]

describe("pointDrag", () => {
  it("from a ◦, adds a point at its segment on the first move and moves that same point after", () => {
    const move = pointDrag(points, 1, true)

    expect(move({ x: 120, y: 40 })).toEqual([{ x: 100, y: 0 }, { x: 120, y: 40 }, { x: 100, y: 100 }])
    expect(move({ x: 140, y: 60 })).toEqual([{ x: 100, y: 0 }, { x: 140, y: 60 }, { x: 100, y: 100 }])
  })

  it("from the ◦ of an edge with no points, adds its first", () => {
    expect(pointDrag([], 0, true)({ x: 5, y: 6 })).toEqual([{ x: 5, y: 6 }])
  })

  it("from a ●, moves only that point", () => {
    const move = pointDrag(points, 0, false)

    expect(move({ x: 80, y: 16 })).toEqual([{ x: 80, y: 16 }, { x: 100, y: 100 }])
    expect(points[0]).toEqual({ x: 100, y: 0 })
  })
})

describe("removePoint", () => {
  it("drops the double-clicked point and keeps the rest in order", () => {
    expect(removePoint(points, 0)).toEqual([{ x: 100, y: 100 }])
  })
})

describe("dragPosition", () => {
  it("snaps to the grid, places freely while Alt is held at that move, and never snaps with snapping off", () => {
    const p = { x: 103.4, y: 25.6 }

    expect(dragPosition(p, true, false)).toEqual({ x: 96, y: 32 })
    expect(dragPosition(p, true, true)).toEqual({ x: 103, y: 26 })
    expect(dragPosition(p, false, false)).toEqual({ x: 103, y: 26 })
  })
})
