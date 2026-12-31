import { getSmoothStepPath, Position } from "@xyflow/react"
import type { Point } from "./bendPath.ts"

export type End = Point & { side: Position }

// Within this of a straight line, a corner isn't one; positions can be off by fractions of a pixel.
const SLACK = 0.5
const same = (a: number, b: number) => Math.abs(a - b) <= SLACK

export const isHorizontal = (a: Point, b: Point) => same(a.y, b.y) && !same(a.x, b.x)
export const isVertical = (a: Point, b: Point) => same(a.x, b.x) && !same(a.y, b.y)

// The line without repeated points, or ones in the middle of a straight run.
export function simplify(line: readonly Point[]): Point[] {
  const out: Point[] = []
  for (const p of line) {
    const last = out.at(-1)
    if (last && same(last.x, p.x) && same(last.y, p.y)) continue
    const before = out.at(-2)
    if (last && before && ((same(before.x, last.x) && same(last.x, p.x)) || (same(before.y, last.y) && same(last.y, p.y)))) out.pop()
    out.push(p)
  }

  return out
}

// Where React Flow's own smoothstep turns, ends included: its path with square corners, read back as points.
export function smoothCorners(source: End, target: End): Point[] {
  const [path] = getSmoothStepPath({ sourceX: source.x, sourceY: source.y, sourcePosition: source.side, targetX: target.x, targetY: target.y, targetPosition: target.side, borderRadius: 0 })
  const numbers = path.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)!.map(Number)

  return simplify(Array.from({ length: numbers.length / 2 }, (_, i) => ({ x: numbers[2 * i]!, y: numbers[2 * i + 1]! })))
}

// The middle of the part of a stretch between `from` and `to`, what the canvas shows, so a long one's handle is in view; its own middle when none of it is.
export function middleInView(a: Point, b: Point, from: Point, to: Point): Point {
  const middle = (p: number, q: number, low: number, high: number) => {
    const [start, end] = [Math.max(Math.min(p, q), low), Math.min(Math.max(p, q), high)]

    return start < end ? (start + end) / 2 : (p + q) / 2
  }

  return { x: middle(a.x, b.x, from.x, to.x), y: middle(a.y, b.y, from.y, to.y) }
}

// How far a line keeps going straight out of a Node before it turns, where a drag bends the stretch joined to it; past a limit's chip.
const STUB = 40

// Dragging one straight stretch of a line sideways, called with each pointer position: the stretches either side grow or shrink to follow.
// The end stretches stay joined to their Nodes, so moving one adds a turn. Returns the line's bend points, its ends left out.
export function stretch(line: readonly Point[], index: number): (p: Point) => Point[] {
  const [a, b] = [line[index]!, line[index + 1]!]
  const flat = isHorizontal(a, b)
  const length = flat ? Math.abs(b.x - a.x) : Math.abs(b.y - a.y)
  const stub = Math.min(STUB, length / 3)
  const from = (p: Point, q: Point): Point => (flat ? { x: Math.round(p.x + Math.sign(q.x - p.x) * stub), y: p.y } : { x: p.x, y: Math.round(p.y + Math.sign(q.y - p.y) * stub) })

  return p => {
    const moved = (q: Point): Point => (flat ? { x: q.x, y: p.y } : { x: p.x, y: q.y })
    const start = index === 0 ? [a, from(a, b), moved(from(a, b))] : [...line.slice(0, index), moved(a)]
    const end = index === line.length - 2 ? [moved(from(b, a)), from(b, a), b] : [moved(b), ...line.slice(index + 2)]

    return simplify([...start, ...end]).slice(1, -1)
  }
}

// How far left of a Node a line comes up to its in port, where it would otherwise reach it through the Node.
export const ENTRY = 32

const across = (end: End) => end.side === Position.Left || end.side === Position.Right

// The line through an edge's saved points with every turn square: it leaves and enters square to its Nodes, wherever they have moved to.
export function squared(source: End, points: readonly Point[], target: End): Point[] {
  const line: Point[] = [source]
  const stops = [...points, target]

  stops.forEach((p, i) => {
    const from = line.at(-1)!
    // Out of its Node first, and into the other last; between two points, whichever way it isn't already going.
    const before = line.at(-2)
    const flat = i === 0 ? across(source) : i === stops.length - 1 ? !across(target) : before ? !isHorizontal(before, from) : true
    // Points saved when loops entered from below, or a Node moved since, end under it or past it: go round to its left.
    if (i === stops.length - 1 && target.side === Position.Left && from.x > target.x && !same(from.y, target.y)) line.push({ x: target.x - ENTRY, y: from.y }, { x: target.x - ENTRY, y: target.y })
    else if (from.x !== p.x && from.y !== p.y) line.push(flat ? { x: p.x, y: from.y } : { x: from.x, y: p.y })
    line.push(p)
  })

  return simplify(line.map(({ x, y }) => ({ x, y })))
}
