import { NODE_TYPES } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { CONTENT_WIDTH, SHAPES, contains, frame, outline, sideInset, type ShapeKind } from "./shapes.ts"

const KINDS = Object.keys(CONTENT_WIDTH) as ShapeKind[]
// A one-line label, a two-line label, and a label with skills under it.
const HEIGHTS = [36, 54, 80]

describe("SHAPES", () => {
  it("gives every node type its flowchart symbol", () => {
    expect(Object.keys(SHAPES).sort()).toEqual([...NODE_TYPES].sort())
    expect(SHAPES.trigger.kind).toBe("terminator")
    expect(SHAPES.agent.kind).toBe("process")
    expect(SHAPES.script.kind).toBe("process")
    expect(SHAPES.gate.kind).toBe("preparation")
    expect(SHAPES.decision.kind).toBe("decision")
    expect(SHAPES.store.kind).toBe("cylinder")
    expect(SHAPES.human.kind).toBe("manual")
    expect(SHAPES.subflow.kind).toBe("predefined")
    expect(SHAPES.end.kind).toBe("terminator")
  })
})

describe.each(KINDS)("%s", kind => {
  describe.each(HEIGHTS)("with content %dpx tall", height => {
    const content = { width: CONTENT_WIDTH[kind], height }
    const box = frame(kind, content)
    const left = (box.width - content.width) / 2

    it("fits the content inside the shape", () => {
      const corners = [
        { x: left, y: box.contentY },
        { x: left + content.width, y: box.contentY },
        { x: left, y: box.contentY + height },
        { x: left + content.width, y: box.contentY + height },
      ]
      for (const corner of corners) expect(contains(kind, box, corner), JSON.stringify(corner)).toBe(true)
    })

    it("puts the side handles on the shape's edge at mid-height", () => {
      const inset = sideInset(kind, box)
      const y = box.height / 2
      expect(contains(kind, box, { x: inset, y })).toBe(true)
      expect(contains(kind, box, { x: inset - 1, y })).toBe(false)
      expect(contains(kind, box, { x: box.width - inset, y })).toBe(true)
      expect(contains(kind, box, { x: box.width - inset + 1, y })).toBe(false)
    })

    it("puts the bottom handles on the shape's edge", () => {
      expect(contains(kind, box, { x: box.width / 2, y: box.height })).toBe(true)
      expect(contains(kind, box, { x: box.width / 2, y: box.height + 1 })).toBe(false)
    })

    it("leaves room for edges between nodes on the 300px grid", () => {
      expect(box.width).toBeLessThanOrEqual(250)
    })
  })

  it("draws a closed outline with real numbers, at node and icon size", () => {
    for (const size of [{ width: 200, height: 60 }, { width: 28, height: 20 }]) {
      const { outline: path, details } = outline(kind, size, 2)
      expect(path).toMatch(/^M .* Z$/)
      for (const d of [path, ...details]) expect(d).not.toMatch(/NaN|Infinity/)
    }
  })
})

describe("outline", () => {
  it("draws a diamond through the midpoints of its box, inset by half the stroke", () => {
    expect(outline("decision", { width: 100, height: 60 }, 2).outline).toBe("M 50 1 L 99 30 L 50 59 L 1 30 Z")
  })

  it("draws a predefined process's side bars inside its box", () => {
    expect(outline("predefined", { width: 100, height: 40 }, 2).details).toEqual(["M 10 1 V 39", "M 90 1 V 39"])
  })

  it("narrows a manual operation towards its bottom", () => {
    expect(outline("manual", { width: 100, height: 40 }, 2).outline).toBe("M 1 1 L 99 1 L 87 39 L 13 39 Z")
  })
})
