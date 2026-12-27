import type { Point } from "../edges/bendPath.ts"

export type Rect = { x: number; y: number; width: number; height: number }
export type Side = "left" | "right" | "top" | "bottom"
// An edge on screen, in the canvas pane's own pixels; a Node's box is missing from `boxes` only if it isn't drawn.
export type ScreenLine = { id: string; source: string; target: string; points: Point[] }
export type Sign = { key: string; edge: string; node: string; way: "from" | "to"; side: Side; x: number; y: number; width: number }

export const SIGN_HEIGHT = 24
// From the pane's edge to a sign, and between a sign and whatever it steps clear of.
const INSET = 8
const GAP = 6
// A Node showing less than this counts as off screen, as its name can't be read.
const SHOWING = 24
// A line showing less than this isn't worth a sign.
const MIN_LINE = 40

const meets = (a: Rect, b: Rect) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y

// The part of a straight stretch inside the pane; undefined when none is.
function clip(a: Point, b: Point, width: number, height: number): [Point, Point] | undefined {
  let [from, to] = [0, 1]
  for (const [start, delta, max] of [[a.x, b.x - a.x, width], [a.y, b.y - a.y, height]] as const) {
    if (delta === 0) {
      if (start < 0 || start > max) return undefined
      continue
    }
    const [enter, leave] = delta > 0 ? [-start / delta, (max - start) / delta] : [(max - start) / delta, -start / delta]
    from = Math.max(from, enter)
    to = Math.min(to, leave)
  }
  if (from >= to) return undefined
  const at = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

  return [at(from), at(to)]
}

// The side of the pane the Node is past, going by where its line leaves.
function sideAt(p: Point, box: Rect, width: number, height: number): Side {
  const past: [Side, number][] = [["left", p.x], ["right", width - p.x], ["top", p.y], ["bottom", height - p.y]]
  const off: Record<Side, boolean> = { left: box.x + box.width < SHOWING, right: box.x > width - SHOWING, top: box.y + box.height < SHOWING, bottom: box.y > height - SHOWING }
  // The nearest side of those the Node is really past; a line can leave one side and come back to a Node past another.
  const sides = past.filter(([side]) => off[side])

  return (sides.length ? sides : past).reduce((a, b) => (b[1] < a[1] ? b : a))[0]
}

// A sign for each end of a visible line whose Node is off screen, where the line leaves the pane; `widthOf` is how wide a Node's sign is.
// `taken` is what else lies over the canvas, such as its minimap.
export function signsFor(lines: readonly ScreenLine[], boxes: ReadonlyMap<string, Rect>, pane: { width: number; height: number }, widthOf: (node: string, way: Sign["way"]) => number, taken: readonly Rect[] = []): Sign[] {
  const { width, height } = pane
  const view: Rect = { x: SHOWING, y: SHOWING, width: width - 2 * SHOWING, height: height - 2 * SHOWING }
  const inTheWay = [...taken, ...[...boxes.values()].filter(b => meets(b, view))]
  const signs: Sign[] = []

  for (const line of lines) {
    const ends = ([["to", line.target], ["from", line.source]] as const).filter(([, node]) => boxes.has(node) && !meets(boxes.get(node)!, view))
    if (!ends.length) continue
    const seen = line.points.slice(1).flatMap((b, i) => clip(line.points[i]!, b, width, height) ? [clip(line.points[i]!, b, width, height)!] : [])
    if (seen.reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0) < MIN_LINE) continue

    for (const [way, node] of ends) {
      const p = way === "to" ? seen.at(-1)![1] : seen[0]![0]
      const side = sideAt(p, boxes.get(node)!, width, height)
      const sign = placed(p, side, widthOf(node, way), pane, inTheWay, signs, s => s.node === node && s.way === way)
      if (sign) signs.push({ key: `${line.id}:${way}`, edge: line.id, node, way, side, ...sign })
    }
  }

  return signs
}

// Against its side of the pane, stepping clear of whatever is in its way; undefined when a sign there already says it, or none fits.
function placed(p: Point, side: Side, w: number, pane: { width: number; height: number }, others: readonly Rect[], signs: readonly Sign[], same: (s: Sign) => boolean) {
  const upright = side === "left" || side === "right"
  const clamp = (v: number, max: number) => Math.min(Math.max(v, INSET), max - INSET)
  const start = {
    x: side === "left" ? INSET : side === "right" ? pane.width - w - INSET : clamp(p.x - w / 2, pane.width - w),
    y: side === "top" ? INSET : side === "bottom" ? pane.height - SIGN_HEIGHT - INSET : clamp(p.y - SIGN_HEIGHT / 2, pane.height - SIGN_HEIGHT),
  }
  const blocks = [...others, ...signs.map((s): Rect => ({ x: s.x, y: s.y, width: s.width, height: SIGN_HEIGHT }))]
  const blocking = ({ x, y }: Point) => blocks.find(b => meets({ x: x - GAP / 2, y: y - GAP / 2, width: w + GAP, height: SIGN_HEIGHT + GAP }, b))
  if (!blocking(start)) return { ...start, width: w }
  // One that would have to step off its line isn't worth saying twice on a side; lines that join before they leave share one.
  if (signs.some(s => same(s) && s.side === side)) return undefined

  // Down or right first, then up or left, as beside the minimap there is no room below.
  for (const forward of [true, false]) {
    const at = { ...start }
    for (let i = 0; i <= blocks.length; i++) {
      const block = blocking(at)
      if (!block) break
      if (upright) at.y = forward ? block.y + block.height + GAP : block.y - SIGN_HEIGHT - GAP
      else at.x = forward ? block.x + block.width + GAP : block.x - w - GAP
    }
    if (!blocking(at) && at.x >= 0 && at.y >= 0 && at.x + w <= pane.width && at.y + SIGN_HEIGHT <= pane.height) return { ...at, width: w }
  }

  return undefined
}
