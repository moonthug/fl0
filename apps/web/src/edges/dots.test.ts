import { describe, expect, it } from "vitest"
import { dotsAt, labelArea, SPACING, trackOf } from "./dots.ts"

const line = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }]
const dots = (d: string) => [...d.matchAll(/M(-?[\d.]+) (-?[\d.]+)h0/g)].map(m => ({ x: Number(m[1]), y: Number(m[2]) }))

describe("trackOf", () => {
  it("cuts each corner as the drawn line does, so it is a little shorter than its square turns", () => {
    const { length } = trackOf(line)
    expect(length).toBeLessThan(400)
    expect(length).toBeGreaterThan(390)
    expect(trackOf([line[0]!, line[1]!]).length).toBe(200)
  })
})

describe("dotsAt", () => {
  it("spaces dots evenly along the line, clear of its ends, and moves them towards its target", () => {
    const track = trackOf([line[0]!, line[1]!])
    const [before, after] = [dots(dotsAt(track, 0)), dots(dotsAt(track, 10))]

    expect(before.map(p => p.x)).toEqual([12, 52, 92, 132, 172])
    expect(after[0]!.x).toBe(before[0]!.x + 10)
    expect(dotsAt(track, SPACING)).toBe(dotsAt(track, 0))
  })

  it("follows the line round a corner", () => {
    expect(dots(dotsAt(trackOf(line), 0)).some(p => p.x === 200 && p.y > 20)).toBe(true)
  })

  it("draws none out of view or over the label", () => {
    const track = trackOf([line[0]!, line[1]!])
    expect(dots(dotsAt(track, 0, { x: 0, y: -10, width: 60, height: 20 })).map(p => p.x)).toEqual([12, 52])
    expect(dots(dotsAt(track, 0, undefined, labelArea("yes", 92, 0))).map(p => p.x)).not.toContain(92)
  })

  it("always has one on an edge too short for the spacing, and none where the ends leave no room", () => {
    for (const moved of [0, 7, 19]) expect(dots(dotsAt(trackOf([{ x: 0, y: 0 }, { x: 50, y: 0 }]), moved)).length).toBeGreaterThan(0)
    expect(dotsAt(trackOf([{ x: 0, y: 0 }, { x: 20, y: 0 }]), 0)).toBe("")
  })
})
