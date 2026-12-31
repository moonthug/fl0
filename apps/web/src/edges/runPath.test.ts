import { describe, expect, it } from "vitest"
import { LOOP_DROP } from "./loopPath.ts"
import { RUN_CLEAR, RUN_REACH, runPath, runRoute } from "./runPath.ts"

const box = (x: number, y: number, width = 200, height = 100) => ({ x, y, width, height })

describe("runRoute", () => {
  const marker = { x: 0, y: 132 }
  const target = box(1000, 0)

  it("runs under the lowest Node between the marker and its target, close beneath it", () => {
    const route = runRoute(marker, target, [box(0, 0), box(400, 300), target])

    expect(route).toEqual({ below: 400 + RUN_CLEAR, inX: 1000 - RUN_CLEAR })
  })

  it("passes under a self-loop's drop, as well as its Node", () => {
    const route = runRoute(marker, target, [box(0, 0), { ...box(400, 300), loop: true }, target])

    expect(route.below).toBe(400 + LOOP_DROP + RUN_CLEAR)
  })

  it("runs below the lowest Node of the whole Flow, so it never threads between its rows", () => {
    const route = runRoute(marker, target, [box(0, 0), box(-900, 2000), box(1500, 2000), target])

    expect(route.below).toBe(2100 + RUN_CLEAR)
  })

  it("stays below the marker itself when nothing it passes is lower", () => {
    expect(runRoute(marker, target, [box(0, 0), target]).below).toBeGreaterThan(marker.y + RUN_CLEAR)
  })

  it("rises left of its target, so a Node under it is not in the way", () => {
    const under = box(1000, 250)
    const route = runRoute(marker, target, [box(0, 0), under, target])

    expect(route).toEqual({ below: 350 + RUN_CLEAR, inX: 1000 - RUN_CLEAR })
  })

  it("moves further left while a Node stands in the column it would rise through", () => {
    const route = runRoute(marker, target, [box(0, 0), box(1000, 250), box(850, 400), target])

    expect(route.riseX).toBe(850 - RUN_CLEAR)
  })

  it("drops beside the marker when nothing stands under it, leaving the column to the marker's handle", () => {
    expect(runRoute(marker, target, [box(0, 0), target]).dropX).toBeUndefined()
  })

  it("steps its drop right of a Node standing under the marker, so the drop doesn't cut through it", () => {
    const under = box(0, 200)
    const route = runRoute(marker, target, [box(0, 0), under, target])
    const { path } = runPath({ x: 80, y: 142 }, { x: 1000, y: 50 }, route, 0)

    expect(route.dropX).toBe(200 + RUN_CLEAR)
    expect(path).toBe(`M 80 142 L ${200 + RUN_CLEAR} 142 L ${200 + RUN_CLEAR} ${300 + RUN_CLEAR} L ${1000 - RUN_CLEAR} ${300 + RUN_CLEAR} L ${1000 - RUN_CLEAR} 50 L 1000 50`)
  })

  // The hop runs at hopY from the rise to the target's own column, so a Node there would be crossed.
  const hopCrosses = (route: ReturnType<typeof runRoute>, nodes: ReturnType<typeof box>[]) =>
    nodes.some(n => {
      const [x0, x1] = [Math.min(route.riseX!, route.inX), Math.max(route.riseX!, route.inX)]
      return n.x < x1 && n.x + n.width > x0 && n.y < route.hopY! && n.y + n.height > route.hopY!
    })

  it("rises right of the target when a Node beside it on the left stands where the hop would run", () => {
    const beside = { ...box(900, 50), width: 60 }
    const route = runRoute(marker, target, [box(0, 0), box(950, 250), beside, target])

    expect(hopCrosses(route, [beside])).toBe(false)
    expect(route.riseX).toBeGreaterThan(target.x + target.width)
  })

  it("moves further right while a Node stands in the column it would rise through on that side", () => {
    const beside = { ...box(900, 50), width: 60 }
    const right = box(1210, 300)
    const route = runRoute(marker, target, [box(0, 0), box(950, 250), beside, right, target])

    expect(hopCrosses(route, [beside, right])).toBe(false)
    expect(route.riseX).toBe(1410 + RUN_CLEAR)
  })
})

describe("the failure Edge on a Flow laid out like fl0-ticket-to-pr", () => {
  // A trigger at the left with the marker under it, a store and an end Node beside the marker's row, a second row, and the target far right with a Node under it.
  const marker = { x: 0, y: 112 }
  const target = box(1400, 0)
  const under = box(1400, 160)
  const nodes = [box(0, 0, 200, 80), box(260, 120, 200, 90), box(500, 130, 120, 60), box(700, 0), box(700, 300), box(1050, 0), box(1050, 200), target, under]
  const route = runRoute(marker, target, nodes)
  const { path } = runPath({ x: 80, y: 122 }, { x: 1400, y: 50 }, route, 0)
  const points = [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => ({ x: Number(m[1]), y: Number(m[2]) }))
  const segments = points.slice(1).map((p, i) => [points[i]!, p] as const)
  const pad = RUN_CLEAR / 2

  it("crosses no Node, nor comes within half its clearance of one, but for its last rise into the target", () => {
    for (const b of nodes.filter(b => b !== target)) {
      const crossed = segments.some(([a, c]) => Math.max(a.x, c.x) > b.x - pad && Math.min(a.x, c.x) < b.x + b.width + pad && Math.max(a.y, c.y) > b.y - pad && Math.min(a.y, c.y) < b.y + b.height + pad)
      expect(crossed, JSON.stringify(b)).toBe(false)
    }
  })

  it("runs along under the Flow's lowest Node, not between its rows", () => {
    const run = segments.find(([a, c]) => a.y === c.y && Math.abs(c.x - a.x) > 500)!

    expect(run[0].y).toBe(Math.max(...nodes.map(n => n.y + n.height)) + RUN_CLEAR)
  })

  it("rises left of the Node under its target", () => {
    expect(route.inX).toBeLessThan(under.x)
  })
})

describe("runPath", () => {
  const source = { x: 80, y: 140 }
  const target = { x: 1000, y: 50 }

  it("drops beside the marker, runs under the Flow and comes in on its target's left", () => {
    const { path } = runPath(source, target, { below: 444, inX: 976 }, 0)
    const x = 80 + RUN_REACH

    expect(path).toBe(`M 80 140 L ${x} 140 L ${x} 444 L 976 444 L 976 50 L 1000 50`)
  })

  it("goes round a Node beside its target", () => {
    const { path } = runPath(source, target, { below: 444, inX: 976, riseX: 900, hopY: 112 }, 0)
    const x = 80 + RUN_REACH

    expect(path).toBe(`M 80 140 L ${x} 140 L ${x} 444 L 900 444 L 900 112 L 976 112 L 976 50 L 1000 50`)
  })

  it("puts its label on the run under the Flow, and rounds its corners as every Edge's are", () => {
    const { path, labelX, labelY } = runPath(source, target, { below: 444, inX: 976 })

    expect(labelY).toBe(444)
    expect(labelX).toBe((80 + RUN_REACH + 976) / 2)
    expect(path).toContain("Q 976 444 976 434")
  })
})
