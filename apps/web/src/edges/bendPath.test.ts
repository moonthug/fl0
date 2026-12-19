import { describe, expect, it } from "vitest"
import { BEND_RADIUS, bendPath } from "./bendPath.ts"

const source = { x: 0, y: 0 }
const target = { x: 200, y: 100 }

describe("bendPath", () => {
  it("rounds a corner at 10px by default, as a smoothstep Edge's are", () => {
    expect(BEND_RADIUS).toBe(10)
  })

  it("runs straight through the points when corners aren't rounded", () => {
    const { path } = bendPath(source, target, [{ x: 100, y: 0 }, { x: 100, y: 100 }], 0)

    expect(path).toBe("M 0 0 L 100 0 L 100 100 L 200 100")
  })

  it("rounds each corner at its point and ends at the target", () => {
    const { path } = bendPath(source, target, [{ x: 100, y: 0 }, { x: 100, y: 100 }], 10)

    expect(path).toBe("M 0 0 L 90 0 Q 100 0 100 10 L 100 90 Q 100 100 110 100 L 200 100")
  })

  it("caps a corner's radius at half the shorter segment beside it", () => {
    const { path } = bendPath(source, { x: 100, y: 10 }, [{ x: 100, y: 0 }], 20)

    expect(path).toBe("M 0 0 L 95 0 Q 100 0 100 5 L 100 10")
  })

  it("puts the label on the middle segment", () => {
    expect(bendPath(source, target, [{ x: 100, y: 0 }, { x: 100, y: 100 }], BEND_RADIUS)).toMatchObject({ labelX: 100, labelY: 50 })
    // Two segments: the one after halfway.
    expect(bendPath(source, { x: 100, y: 100 }, [{ x: 100, y: 0 }], BEND_RADIUS)).toMatchObject({ labelX: 100, labelY: 50 })
  })

  it("gives the centre of each segment as a midpoint", () => {
    const { midpoints } = bendPath(source, target, [{ x: 100, y: 0 }, { x: 100, y: 100 }], BEND_RADIUS)

    expect(midpoints).toEqual([{ x: 50, y: 0 }, { x: 100, y: 50 }, { x: 150, y: 100 }])
  })

  it("draws a straight line with one midpoint when there are no points", () => {
    expect(bendPath(source, target, [], BEND_RADIUS)).toEqual({ path: "M 0 0 L 200 100", labelX: 100, labelY: 50, midpoints: [{ x: 100, y: 50 }] })
  })
})
