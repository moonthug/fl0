import { BEND_RADIUS, type Point } from "./bendPath.ts"

// Where along an edge each point of its drawn line is, its rounded corners flattened, so a dot can be put at any distance.
export type Track = { points: Point[]; at: number[]; length: number }
export type Area = { x: number; y: number; width: number; height: number }

// Enough steps that a dot turns smoothly through a corner.
const CORNER_STEPS = 5
// How far apart dots run, on the canvas.
export const SPACING = 40
// How far clear of a line's ends dots stay, so none is drawn over a handle or an arrowhead.
const END = 12

export function trackOf(line: readonly Point[], radius = BEND_RADIUS): Track {
  const points: Point[] = []
  const between = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
  const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)

  line.forEach((p, i) => {
    const [prev, next] = [line[i - 1], line[i + 1]]
    const r = prev && next ? Math.min(radius, dist(prev, p) / 2, dist(p, next) / 2) : 0
    if (!prev || !next || r === 0) return void points.push(p)
    const [from, to] = [between(p, prev, r / dist(p, prev)), between(p, next, r / dist(p, next))]
    // The same quadratic curve bendPath draws.
    for (let s = 0; s <= CORNER_STEPS; s++) points.push(between(between(from, p, s / CORNER_STEPS), between(p, to, s / CORNER_STEPS), s / CORNER_STEPS))
  })
  const at = [0]
  for (let i = 1; i < points.length; i++) at.push(at[i - 1]! + dist(points[i - 1]!, points[i]!))

  return { points, at, length: at.at(-1)! }
}

const round = (n: number) => Math.round(n * 10) / 10
const inside = (p: Point, a: Area) => p.x >= a.x && p.x <= a.x + a.width && p.y >= a.y && p.y <= a.y + a.height

// The dots on a line, `moved` along it, as one path of points a round line cap makes dots of: only those in `view`, and none over `label`.
// An edge too short for the spacing still has one.
export function dotsAt({ points, at, length }: Track, moved: number, view?: Area, label?: Area): string {
  const usable = length - 2 * END
  if (usable <= 0) return ""
  const gap = Math.min(SPACING, usable)
  let path = ""
  let i = 1

  for (let d = END + (moved % gap); d <= length - END; d += gap) {
    while (i < at.length - 1 && at[i]! < d) i++
    const [a, b] = [points[i - 1]!, points[i]!]
    const share = (d - at[i - 1]!) / (at[i]! - at[i - 1]! || 1)
    const p = { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share }
    if ((view && !inside(p, view)) || (label && inside(p, label))) continue
    path += `M${round(p.x)} ${round(p.y)}h0`
  }

  return path
}

// The space an edge's label takes, near enough to keep dots off its words.
export function labelArea(label: unknown, x: number, y: number): Area | undefined {
  if (typeof label !== "string" || !label) return undefined
  const width = label.length * 6.5 + 20

  return { x: x - width / 2, y: y - 14, width, height: 28 }
}
