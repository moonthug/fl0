import { describe, expect, it } from "vitest"
import { SIGN_HEIGHT, signsFor, type Rect, type ScreenLine } from "./offscreen.ts"

const pane = { width: 1000, height: 600 }
const at = (x: number, y: number): Rect => ({ x, y: y - 40, width: 188, height: 80 })
const boxes = new Map([["left", at(-900, 300)], ["here", at(400, 300)], ["right", at(1900, 300)], ["below", at(400, 1500)]])
const line = (id: string, source: string, target: string, points: [number, number][]): ScreenLine => ({ id, source, target, points: points.map(([x, y]) => ({ x, y })) })
const signs = (lines: ScreenLine[], taken: Rect[] = [], extra: [string, Rect][] = []) => signsFor(lines, new Map([...boxes, ...extra]), pane, () => 150, taken)

describe("signsFor", () => {
  it("names the Node a line runs to or comes from only when it is off screen", () => {
    expect(signs([line("a", "here", "right", [[588, 300], [1900, 300]])])).toMatchObject([{ node: "right", way: "to", side: "right", x: 842, y: 288 }])
    expect(signs([line("b", "left", "here", [[-712, 300], [400, 300]])])).toMatchObject([{ node: "left", way: "from", side: "left", x: 8 }])
    expect(signs([line("c", "here", "below", [[494, 340], [494, 1460]])])).toMatchObject([{ node: "below", way: "to", side: "bottom", y: 600 - SIGN_HEIGHT - 8 }])
  })

  it("names both ends of a line that only passes through, and nothing for one not on screen", () => {
    expect(signs([line("a", "left", "right", [[-712, 100], [1900, 100]])]).map(s => [s.way, s.node])).toEqual([["to", "right"], ["from", "left"]])
    expect(signs([line("b", "left", "right", [[-712, 900], [1900, 900]])])).toEqual([])
  })

  it("says a Node once a side for lines that leave together, and once a line for ones that leave apart", () => {
    const to = (id: string, y: number) => line(id, "here", "right", [[588, y], [1900, y]])
    expect(signs([to("a", 100), to("b", 102)])).toHaveLength(1)
    expect(signs([to("a", 100), to("b", 200)])).toHaveLength(2)
  })

  it("steps clear of Nodes, other signs and whatever lies over the canvas, and stays in the pane", () => {
    const near: [string, Rect] = ["near", at(830, 300)]
    const map = { x: 780, y: 430, width: 220, height: 170 }
    const lines = [line("a", "near", "right", [[1018, 300], [900, 300], [1900, 300]]), line("b", "here", "right", [[588, 560], [1900, 560]]), line("c", "right", "here", [[1900, 310], [588, 310]])]
    const found = signs(lines, [map], [near])
    const all = [...found.map((s): Rect => ({ x: s.x, y: s.y, width: s.width, height: SIGN_HEIGHT })), near[1], map]

    expect(found.length).toBeGreaterThan(1)
    all.forEach((p, i) => all.slice(i + 1).forEach(q => expect(p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height, JSON.stringify([p, q])).toBe(false)))
    for (const s of found) expect(s.y >= 0 && s.y + SIGN_HEIGHT <= pane.height).toBe(true)
  })
})
