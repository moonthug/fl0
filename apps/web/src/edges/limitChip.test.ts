import { Position } from "@xyflow/react"
import { describe, expect, it } from "vitest"
import { chipAt, CHIP_OFFSET } from "./limitChip.ts"

describe("chipAt", () => {
  it("sits 14px along the edge from where it leaves", () => {
    expect(CHIP_OFFSET).toBe(14)
    expect(chipAt({ x: 10, y: 20 }, Position.Right)).toEqual({ x: 24, y: 20 })
    expect(chipAt({ x: 10, y: 20 }, Position.Bottom)).toEqual({ x: 10, y: 34 })
    expect(chipAt({ x: 10, y: 20 }, Position.Top)).toEqual({ x: 10, y: 6 })
    expect(chipAt({ x: 10, y: 20 }, Position.Left)).toEqual({ x: -4, y: 20 })
  })

  it("heads for a bent edge's first point instead of the side it leaves", () => {
    expect(chipAt({ x: 0, y: 0 }, Position.Right, { x: 0, y: 100 })).toEqual({ x: 0, y: 14 })
    expect(chipAt({ x: 0, y: 0 }, Position.Right, { x: 30, y: 40 })).toEqual({ x: 8.4, y: 11.2 })
  })

  it("falls back to the side when the first point is on the source", () => {
    expect(chipAt({ x: 5, y: 5 }, Position.Bottom, { x: 5, y: 5 })).toEqual({ x: 5, y: 19 })
  })
})
