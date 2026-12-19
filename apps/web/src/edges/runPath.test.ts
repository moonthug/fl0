import { describe, expect, it } from "vitest"
import { LOOP_DROP } from "./loopPath.ts"
import { RUN_CLEAR, RUN_REACH, runPath, runRoute } from "./runPath.ts"

const box = (x: number, y: number, width = 200, height = 100) => ({ x, y, width, height })

describe("runRoute", () => {
  const marker = { x: 0, y: 132 }
  const target = box(1000, 0)

  it("runs under the lowest Node between the marker and its target, close beneath it", () => {
    const route = runRoute(marker, target, [box(0, 0), box(400, 300), target])

    expect(route).toEqual({ below: 400 + RUN_CLEAR })
  })

  it("passes under a self-loop's drop, as well as its Node", () => {
    const route = runRoute(marker, target, [box(0, 0), { ...box(400, 300), loop: true }, target])

    expect(route.below).toBe(400 + LOOP_DROP + RUN_CLEAR)
  })

  it("ignores a Node left of the marker or right of the target, which the Edge never passes", () => {
    const route = runRoute(marker, target, [box(0, 0), box(-900, 2000), box(1500, 2000), target])

    expect(route.below).toBeLessThan(2000)
  })

  it("stays below the marker itself when nothing it passes is lower", () => {
    expect(runRoute(marker, target, [box(0, 0), target]).below).toBeGreaterThan(marker.y + RUN_CLEAR)
  })

  it("rises left of a Node under its target and hops across just beneath the target, so it crosses neither", () => {
    const under = box(1000, 250)
    const route = runRoute(marker, target, [box(0, 0), under, target])

    expect(route).toEqual({ below: 350 + RUN_CLEAR, riseX: 1000 - RUN_CLEAR, hopY: 100 + RUN_CLEAR / 2 })
  })

  it("moves further left while a Node stands in the column it would rise through", () => {
    const route = runRoute(marker, target, [box(0, 0), box(1000, 250), box(850, 400), target])

    expect(route.riseX).toBe(850 - RUN_CLEAR)
  })
})

describe("runPath", () => {
  const source = { x: 80, y: 140 }
  const target = { x: 1100, y: 100 }

  it("drops beside the marker, runs under the Flow and comes up into its target", () => {
    const { path } = runPath(source, target, { below: 444 }, 0)
    const x = 80 + RUN_REACH

    expect(path).toBe(`M 80 140 L ${x} 140 L ${x} 444 L 1100 444 L 1100 100`)
  })

  it("goes round a Node under its target", () => {
    const { path } = runPath(source, target, { below: 444, riseX: 956, hopY: 122 }, 0)
    const x = 80 + RUN_REACH

    expect(path).toBe(`M 80 140 L ${x} 140 L ${x} 444 L 956 444 L 956 122 L 1100 122 L 1100 100`)
  })

  it("puts its label on the run under the Flow, and rounds its corners as every Edge's are", () => {
    const { path, labelX, labelY } = runPath(source, target, { below: 444 })

    expect(labelY).toBe(444)
    expect(labelX).toBe((80 + RUN_REACH + 1100) / 2)
    expect(path).toContain("Q 1100 444 1100 434")
  })
})
