import { describe, expect, it } from "vitest"
import { backRoutes } from "./backRoute.ts"

const box = (x: number, y: number, width = 192, height = 80) => ({ x, y, width, height })
const from = box(640, 0, 192, 192)
const to = box(0, 0)

describe("backRoutes", () => {
  it("goes round the switch, under it and to the left of its target", () => {
    const [points] = backRoutes(from, [{ y: 80, to }], [from, to])

    expect(points).toEqual([{ x: 896, y: 80 }, { x: 896, y: 224 }, { x: -32, y: 224 }])
  })

  it("nests the lanes, the top row's outermost, so none crosses another", () => {
    const routes = backRoutes(from, [80, 112, 144].map(y => ({ y, to })), [from, to])

    expect(routes.map(r => r[1])).toEqual([{ x: 928, y: 256 }, { x: 912, y: 240 }, { x: 896, y: 224 }])
  })

  it("passes under a Node in the way, and one below that", () => {
    const [points] = backRoutes(from, [{ y: 80, to }], [from, to, box(320, 180), box(320, 280)])

    expect(points![1]!.y).toBeGreaterThanOrEqual(360 + 16)
  })
})
