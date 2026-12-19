export type Point = { x: number; y: number }

export type BendPath = { path: string; labelX: number; labelY: number; midpoints: Point[] }

// How round every Edge's corner is drawn, before short segments cap it; a smoothstep Edge's borderRadius matches it.
export const BEND_RADIUS = 10

// Two decimals keep the path short without moving it by a visible amount.
const num = (v: number) => String(Math.round(v * 100) / 100 || 0)
const at = (p: Point) => `${num(p.x)} ${num(p.y)}`

// `p` moved `d` along the line from `p` towards `q`.
function toward(p: Point, q: Point, d: number): Point {
  const len = Math.hypot(q.x - p.x, q.y - p.y)
  return len === 0 ? p : { x: p.x + ((q.x - p.x) * d) / len, y: p.y + ((q.y - p.y) * d) / len }
}

// Straight segments from source through each point to target, each corner rounded with a quadratic curve.
export function bendPath(source: Point, target: Point, points: readonly Point[], radius: number): BendPath {
  const all = [source, ...points, target]
  const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)
  let path = `M ${at(source)}`

  for (let i = 1; i < all.length - 1; i++) {
    const [prev, p, next] = [all[i - 1]!, all[i]!, all[i + 1]!]
    // Half the shorter neighbour, so two corners on one segment never overlap.
    const r = Math.min(radius, dist(prev, p) / 2, dist(p, next) / 2)
    path += r > 0 ? ` L ${at(toward(p, prev, r))} Q ${at(p)} ${at(toward(p, next, r))}` : ` L ${at(p)}`
  }
  path += ` L ${at(target)}`

  const midpoints = all.slice(1).map((b, i) => ({ x: (all[i]!.x + b.x) / 2, y: (all[i]!.y + b.y) / 2 }))
  // With an even count there is no middle segment, so the label takes the one just after halfway.
  const label = midpoints[Math.floor(midpoints.length / 2)]!

  return { path, labelX: label.x, labelY: label.y, midpoints }
}
