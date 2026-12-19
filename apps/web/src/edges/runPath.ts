import { BEND_RADIUS, bendPath, type Point } from "./bendPath.ts"
import { LOOP_DROP } from "./loopPath.ts"

// `loop` when the Node has a self-loop, whose drop under it the Edge must pass beneath.
export type Box = { x: number; y: number; width: number; height: number; loop?: boolean }

// A stretch of the failure Edge's run, from x0 to x1, at height y.
export type RunStep = { x0: number; x1: number; y: number }

// The heights the failure Edge runs at along its way, and the column and height it goes round by when a Node sits under its target.
export type RunRoute = { steps: RunStep[]; riseX?: number; hopY?: number }

// How far right of the run marker the Edge drops, and how far it keeps under the Nodes it passes (and their self-loops).
export const RUN_REACH = 16
export const RUN_CLEAR = 24
// The marker's drawn height, near enough to keep the Edge's run below it.
const MARKER_HEIGHT = 24
// How far from the marker the Edge keeps below it at most, so it drops and rises again only once it is clear of the marker.
export const RUN_HOLD = 360
// Neighbouring steps closer in height or narrower than this merge; a rise between two lower steps narrower than RUN_DIP is filled in.
export const RUN_MERGE = 4 * BEND_RADIUS
export const RUN_DIP = 240

// Close under each Node between the marker and the target, so the Edge crosses none of them and follows the Flow's bottom edge.
export function runRoute(marker: Point, target: Box, nodes: readonly Box[]): RunRoute {
  const pad = RUN_CLEAR / 2
  const from = marker.x
  const to = target.x + target.width
  const passed = nodes.filter(n => n.x + n.width + pad > from && n.x - pad < to)
  const bottom = (n: Box) => n.y + n.height + (n.loop ? LOOP_DROP : 0)

  // Each step changes height only past a Node's padded side, so its corners keep clear of the Node.
  const xs = [...new Set([from, to, ...passed.flatMap(n => [n.x - pad, n.x + n.width + pad])])].filter(x => x >= from && x <= to).sort((a, b) => a - b)
  const raw = xs.slice(1).map((x1, i) => {
    const x0 = xs[i]!
    const over = passed.filter(n => n.x - pad < x1 && n.x + n.width + pad > x0)
    return { x0, x1, y: over.length ? Math.max(...over.map(bottom)) + RUN_CLEAR : undefined }
  })
  // A gap between Nodes has nothing to clear, so it keeps the higher of its neighbours' heights and the Edge turns no more than it must.
  const nearest = (i: number, by: number) => {
    for (let j = i + by; j >= 0 && j < raw.length; j += by) if (raw[j]!.y !== undefined) return raw[j]!.y!
    return undefined
  }
  let steps: RunStep[] = raw.map((r, i) => ({ x0: r.x0, x1: r.x1, y: r.y ?? Math.min(nearest(i, -1) ?? Infinity, nearest(i, 1) ?? Infinity) }))

  // Below the marker until a step is lower anyway, or the Edge is well clear of it.
  const floor = marker.y + MARKER_HEIGHT + RUN_CLEAR
  for (const step of steps) {
    if (step.y >= floor || step.x0 >= from + RUN_HOLD) break
    step.y = floor
  }

  // Smoothing only ever lowers a step, so it never brings the Edge up into a Node; it saves corners the eye would read as noise.
  const near = (a: RunStep, b: RunStep) => Math.abs(a.y - b.y) < RUN_MERGE || a.x1 - a.x0 < RUN_MERGE || b.x1 - b.x0 < RUN_MERGE
  for (let changed = true; changed; ) {
    changed = false
    for (let i = 0; i < steps.length - 1 && !changed; i++) {
      const a = steps[i]!
      const b = steps[i + 1]!
      if (near(a, b)) {
        steps = [...steps.slice(0, i), { x0: a.x0, x1: b.x1, y: Math.max(a.y, b.y) }, ...steps.slice(i + 2)]
        changed = true
      }
    }
    // A short rise between two lower steps is filled in to the shallower of them.
    for (let i = 1; i < steps.length - 1 && !changed; i++) {
      const [l, m, r] = [steps[i - 1]!, steps[i]!, steps[i + 1]!]
      if (m.y < l.y && m.y < r.y && m.x1 - m.x0 < RUN_DIP) {
        steps[i] = { ...m, y: Math.min(l.y, r.y) }
        changed = true
      }
    }
  }

  // A drop that would land on a short step and at once step down again goes straight to the lower one.
  while (steps.length > 1 && steps[0]!.x1 - from < RUN_HOLD && steps[1]!.y > steps[0]!.y) steps = [{ ...steps[1]!, x0: from }, ...steps.slice(2)]

  const stepAt = (x: number) => (steps.find(s => x >= s.x0 && x <= s.x1) ?? steps[0]!).y
  const hopY = target.y + target.height + RUN_CLEAR / 2
  const others = nodes.filter(n => n !== target)
  // The Nodes a rise up column `x` from its step to `top` would cross, or brush past.
  const inColumn = (x: number, top: number) =>
    others.filter(n => x > n.x - pad && x < n.x + n.width + pad && n.y < stepAt(x) && n.y + n.height > top)

  let blockers = inColumn(target.x + target.width / 2, target.y + target.height)
  if (!blockers.length) return { steps }

  let riseX = Math.min(target.x, ...blockers.map(n => n.x)) - RUN_CLEAR
  // Each pass moves left of what stood in the way, so it ends within one pass a Node.
  for (let i = 0; i < nodes.length; i++) {
    blockers = inColumn(riseX, hopY)
    if (!blockers.length) break
    riseX = Math.min(...blockers.map(n => n.x)) - RUN_CLEAR
  }

  return { steps, riseX, hopY }
}

export type RunPath = { path: string; labelX: number; labelY: number }

// Out of the marker, down beside it, along under the Nodes it passes, turning where their bottoms change, and up into the target from beneath.
export function runPath(source: Point, target: Point, route: RunRoute, radius = BEND_RADIUS): RunPath {
  const dropX = source.x + RUN_REACH
  const { riseX, hopY } = route
  const round = riseX !== undefined && hopY !== undefined
  const endX = round ? riseX : target.x
  const shown = route.steps.filter(s => s.x1 > dropX && s.x0 < endX).map(s => ({ ...s, x0: Math.max(s.x0, dropX), x1: Math.min(s.x1, endX) }))
  const steps = shown.length ? shown : [{ x0: dropX, x1: endX, y: route.steps[0]!.y }]

  const points = [{ x: dropX, y: source.y }, { x: dropX, y: steps[0]!.y }]
  for (const [i, step] of steps.slice(1).entries()) points.push({ x: step.x0, y: steps[i]!.y }, { x: step.x0, y: step.y })
  const last = steps.at(-1)!.y
  points.push(...(round ? [{ x: riseX, y: last }, { x: riseX, y: hopY }, { x: target.x, y: hopY }] : [{ x: target.x, y: last }]))

  // The label sits on the longest step, where there is most room for it.
  const longest = steps.reduce((a, b) => (b.x1 - b.x0 > a.x1 - a.x0 ? b : a))
  return { path: bendPath(source, target, points, radius).path, labelX: (longest.x0 + longest.x1) / 2, labelY: longest.y }
}
