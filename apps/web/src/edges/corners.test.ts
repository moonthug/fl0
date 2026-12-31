import { Position } from "@xyflow/react"
import { describe, expect, it } from "vitest"
import { middleInView, simplify, smoothCorners, squared, stretch } from "./corners.ts"

const p = (x: number, y: number) => ({ x, y })
const out = (x: number, y: number, side = Position.Right) => ({ x, y, side })
const into = (x: number, y: number, side = Position.Left) => ({ x, y, side })
// Every stretch of a line runs along one axis.
const isSquare = (line: { x: number; y: number }[]) => line.slice(1).every((b, i) => b.x === line[i]!.x || b.y === line[i]!.y)

describe("smoothCorners", () => {
  it("reads back where React Flow's own route turns, ends included", () => {
    expect(smoothCorners(out(0, 0), into(200, 80))).toEqual([p(0, 0), p(100, 0), p(100, 80), p(200, 80)])
    expect(smoothCorners(out(0, 0), into(200, 0))).toEqual([p(0, 0), p(200, 0)])
  })
})

describe("simplify", () => {
  it("drops repeats and points along a straight run", () => {
    expect(simplify([p(0, 0), p(50, 0), p(50, 0), p(100, 0), p(100, 40)])).toEqual([p(0, 0), p(100, 0), p(100, 40)])
  })
})

describe("stretch", () => {
  const line = [p(0, 0), p(100, 0), p(100, 80), p(200, 80)]

  it("moves an upright stretch left or right only, and the flat ones either side follow", () => {
    expect(stretch(line, 1)(p(140, 999))).toEqual([p(140, 0), p(140, 80)])
  })

  it("moves a flat stretch up or down only", () => {
    const under = [p(0, 0), p(0, 100), p(300, 100), p(300, 0)]
    expect(stretch(under, 1)(p(999, 160))).toEqual([p(0, 160), p(300, 160)])
  })

  it("keeps a straight edge joined to both Nodes, stepping out and back", () => {
    expect(stretch([p(0, 0), p(300, 0)], 0)(p(150, 48))).toEqual([p(40, 0), p(40, 48), p(260, 48), p(260, 0)])
  })

  it("keeps an end stretch joined to its Node", () => {
    expect(stretch(line, 0)(p(50, -32))).toEqual([p(33, 0), p(33, -32), p(100, -32), p(100, 80)])
  })

  it("leaves no points once a straight edge is dragged back to where it was", () => {
    expect(stretch([p(0, 0), p(300, 0)], 0)(p(150, 0))).toEqual([])
  })

  it("works from where the drag began, however many moves it takes", () => {
    const move = stretch(line, 1)
    move(p(20, 0))
    expect(move(p(60, 0))).toEqual([p(60, 0), p(60, 80)])
  })
})

describe("middleInView", () => {
  it("is the middle of what shows of a long stretch, and its own middle when none does", () => {
    expect(middleInView(p(0, 50), p(1000, 50), p(600, 0), p(800, 400))).toEqual(p(700, 50))
    expect(middleInView(p(0, 50), p(1000, 50), p(-100, 0), p(2000, 400))).toEqual(p(500, 50))
    expect(middleInView(p(0, 50), p(100, 50), p(600, 0), p(800, 400))).toEqual(p(50, 50))
  })
})

describe("squared", () => {
  const points = [p(100, 0), p(100, 80)]

  it("draws the points as they are while their Nodes stay put", () => {
    expect(squared(out(0, 0), points, into(200, 80))).toEqual([p(0, 0), ...points, p(200, 80)])
  })

  it("follows a Node that moves, keeping the upright where it was put", () => {
    expect(squared(out(0, 30), points, into(200, 200))).toEqual([p(0, 30), p(100, 30), p(100, 200), p(200, 200)])
  })

  it("goes round to the left of a Node its points end under, as loops saved before they entered there do", () => {
    const line = squared(out(500, 0), [p(540, 0), p(540, 200), p(150, 200)], into(100, 40))

    expect(line).toEqual([p(500, 0), p(540, 0), p(540, 200), p(68, 200), p(68, 40), p(100, 40)])
  })

  it("leaves a bottom handle downwards and enters from beneath", () => {
    const line = squared(out(10, 0, Position.Bottom), [p(0, 100), p(300, 100)], into(320, 0, Position.Bottom))
    expect(line).toEqual([p(10, 0), p(10, 100), p(320, 100), p(320, 0)])
  })

  it("never slants, wherever the Nodes and points are", () => {
    for (const [x, y] of [[-300, 40], [170, 13], [90, -77]] as const) expect(isSquare(squared(out(x, y), [p(3, 5), p(70, 41), p(9, 90)], into(y, x)))).toBe(true)
  })
})
