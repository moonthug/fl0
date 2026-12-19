import { describe, expect, it } from "vitest"
import { BEND_RADIUS } from "./bendPath.ts"
import { LOOP_DROP } from "./loopPath.ts"
import { RUN_CLEAR, RUN_REACH, runPath, runRoute, type Box, type RunRoute } from "./runPath.ts"

const box = (x: number, y: number, width = 200, height = 100): Box => ({ x, y, width, height })

// The y the route runs at, at x.
const yAt = (route: RunRoute, x: number) => route.steps.find(s => x >= s.x0 && x <= s.x1)!.y

// The straight segments of a path drawn with no rounding.
const segmentsOf = (path: string) => {
  const points = [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => ({ x: Number(m[1]), y: Number(m[2]) }))
  return points.slice(1).map((p, i) => [points[i]!, p] as const)
}

const crosses = (segments: ReturnType<typeof segmentsOf>, b: Box, pad: number) =>
  segments.some(
    ([a, c]) => Math.max(a.x, c.x) > b.x - pad && Math.min(a.x, c.x) < b.x + b.width + pad && Math.max(a.y, c.y) > b.y - pad && Math.min(a.y, c.y) < b.y + b.height + pad,
  )

describe("runRoute", () => {
  const marker = { x: 0, y: 132 }
  const target = box(1000, 0)

  it("runs close under the Nodes it passes, wherever the corners fall", () => {
    const route = runRoute(marker, target, [box(0, 0), box(400, 300), target])

    expect(yAt(route, 500)).toBe(400 + RUN_CLEAR)
    expect(route.steps[0]!.x0).toBe(marker.x)
    expect(route.steps.at(-1)!.x1).toBe(target.x + target.width)
  })

  it("steps up and down with the bottoms of the Nodes it passes, not at the lowest all the way along", () => {
    const route = runRoute(marker, box(1600, 0), [box(0, 0), box(300, 200), box(700, 500), box(1100, 200), box(1600, 0)])

    expect(yAt(route, 400)).toBe(300 + RUN_CLEAR)
    expect(yAt(route, 800)).toBe(600 + RUN_CLEAR)
    expect(yAt(route, 1200)).toBe(300 + RUN_CLEAR)
  })

  it("merges neighbouring steps close in height, so small differences add no corners", () => {
    const route = runRoute(marker, box(1600, 0), [box(0, 0), box(300, 300), box(520, 300 + BEND_RADIUS), box(740, 300), box(1600, 0)])
    const under = route.steps.filter(s => s.x1 > 300 && s.x0 < 940)

    expect(under).toHaveLength(1)
    expect(under[0]!.y).toBe(400 + BEND_RADIUS + RUN_CLEAR)
  })

  it("passes under a self-loop's drop, as well as its Node", () => {
    const route = runRoute(marker, target, [box(0, 0), { ...box(400, 300), loop: true }, target])

    expect(yAt(route, 500)).toBe(400 + LOOP_DROP + RUN_CLEAR)
  })

  it("ignores a Node left of the marker or right of the target, which the Edge never passes", () => {
    const route = runRoute(marker, target, [box(0, 0), box(-900, 2000), box(1500, 2000), target])

    expect(Math.max(...route.steps.map(s => s.y))).toBeLessThan(2000)
  })

  it("stays below the marker until it is clear of it, then comes up under the Nodes it passes", () => {
    const route = runRoute(marker, target, [box(0, 0), target])

    expect(yAt(route, 100)).toBeGreaterThan(marker.y + RUN_CLEAR)
    expect(yAt(route, 1100)).toBe(100 + RUN_CLEAR)
  })

  it("drops straight to a lower step close by the marker, rather than stepping down twice", () => {
    const route = runRoute(marker, target, [box(0, 0), box(300, 300), target])

    expect(yAt(route, 100)).toBe(400 + RUN_CLEAR)
  })

  it("fills in a short rise between two lower steps, rather than turning four corners for it", () => {
    const route = runRoute(marker, box(1600, 0), [box(0, 0), box(300, 300), box(560, 0, 80), box(700, 300), box(1600, 0)])

    expect(yAt(route, 600)).toBe(400 + RUN_CLEAR)
  })

  it("rises left of a Node under its target and hops across just beneath the target, so it crosses neither", () => {
    const under = box(1000, 250)
    const route = runRoute(marker, target, [box(0, 0), under, target])

    expect(route).toMatchObject({ riseX: 1000 - RUN_CLEAR, hopY: 100 + RUN_CLEAR / 2 })
    // The rise leaves from the step it is on, above the Node under the target, not from under that Node.
    expect(yAt(route, route.riseX!)).toBeLessThan(under.y)
  })

  it("moves further left while a Node stands in the column it would rise through", () => {
    const route = runRoute(marker, target, [box(0, 0), box(1000, 250), box(850, 400), target])

    expect(route.riseX).toBe(850 - RUN_CLEAR)
  })
})

describe("runPath", () => {
  const source = { x: 80, y: 140 }
  const target = { x: 1100, y: 100 }
  const x = 80 + RUN_REACH

  it("drops beside the marker, runs under the Flow and comes up into its target", () => {
    const { path } = runPath(source, target, { steps: [{ x0: 0, x1: 1200, y: 444 }] }, 0)

    expect(path).toBe(`M 80 140 L ${x} 140 L ${x} 444 L 1100 444 L 1100 100`)
  })

  it("turns at each x where the run's height changes", () => {
    const steps = [
      { x0: 0, x1: 300, y: 200 },
      { x0: 300, x1: 700, y: 444 },
      { x0: 700, x1: 1200, y: 250 },
    ]
    const { path } = runPath(source, target, { steps }, 0)

    expect(path).toBe(`M 80 140 L ${x} 140 L ${x} 200 L 300 200 L 300 444 L 700 444 L 700 250 L 1100 250 L 1100 100`)
  })

  it("goes round a Node under its target", () => {
    const steps = [
      { x0: 0, x1: 900, y: 444 },
      { x0: 900, x1: 1200, y: 500 },
    ]
    const { path } = runPath(source, target, { steps, riseX: 856, hopY: 122 }, 0)

    expect(path).toBe(`M 80 140 L ${x} 140 L ${x} 444 L 856 444 L 856 122 L 1100 122 L 1100 100`)
  })

  it("puts its label on the longest step, and rounds its corners as every Edge's are", () => {
    const steps = [
      { x0: 0, x1: 300, y: 200 },
      { x0: 300, x1: 900, y: 444 },
      { x0: 900, x1: 1200, y: 250 },
    ]
    const { path, labelX, labelY } = runPath(source, target, { steps })

    expect(labelY).toBe(444)
    expect(labelX).toBe(600)
    expect(path).toContain("Q 1100 250 1100 240")
  })
})

describe("the failure Edge on a Flow laid out like fl0-ticket-to-pr", () => {
  // A trigger at the left, the marker under it, a store and an end Node beside the marker's row, and the target far right with a Node under it.
  const trigger = box(0, 0, 200, 80)
  const marker = { x: 0, y: 112 }
  const store = box(260, 120, 200, 90)
  const end = box(500, 130, 120, 60)
  const middle = box(700, 0, 200, 300)
  const target = box(1400, 0, 200, 100)
  const under = box(1400, 160, 200, 100)
  const nodes = [trigger, store, end, middle, target, under]
  const route = runRoute(marker, target, nodes)
  const source = { x: marker.x + 80, y: marker.y + 10 }
  const into = { x: target.x + target.width / 2, y: target.y + target.height }
  const segments = segmentsOf(runPath(source, into, route, 0).path)

  it("crosses no Node, nor comes within half its clearance of one", () => {
    for (const b of nodes.filter(b => b !== target)) expect(crosses(segments, b, RUN_CLEAR / 2), JSON.stringify(b)).toBe(false)
    // Only its last segment, rising into the target, touches the target.
    expect(crosses(segments.slice(0, -1), target, 0)).toBe(false)
  })

  it("comes back up after the tall Node, rather than staying at its bottom", () => {
    expect(yAt(route, 400)).toBe(store.y + store.height + RUN_CLEAR)
    expect(yAt(route, 800)).toBe(middle.y + middle.height + RUN_CLEAR)
    expect(yAt(route, 1200)).toBeLessThan(middle.y + middle.height)
  })

  it("still goes round the Node under its target", () => {
    expect(route.riseX).toBeLessThan(under.x)
  })
})
