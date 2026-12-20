import type { NodeType } from "@fl0/graph"

// The standard flowchart symbol for each Node type, so a Flow reads as a flow diagram.
export type ShapeKind = "terminator" | "process" | "preparation" | "decision" | "cylinder" | "manual" | "predefined"

export const SHAPES: Record<NodeType, { kind: ShapeKind }> = {
  trigger: { kind: "terminator" },
  agent: { kind: "process" },
  script: { kind: "process" },
  gate: { kind: "preparation" },
  decision: { kind: "decision" },
  store: { kind: "cylinder" },
  human: { kind: "manual" },
  subflow: { kind: "predefined" },
  end: { kind: "terminator" },
}

// A box's corner radius at node size, so an agent and a script, both a process, differ without colour.
export const CORNER: Partial<Record<NodeType, number>> = { agent: 14, script: 3, subflow: 5 }

export type Size = { width: number; height: number }

// One size per shape, whatever the Node says, so Nodes line up and none is wider than 200px on the shipped Flows' 300px grid.
export const SIZE: Record<ShapeKind, Size> = {
  terminator: { width: 188, height: 52 },
  process: { width: 188, height: 60 },
  preparation: { width: 196, height: 60 },
  decision: { width: 176, height: 88 },
  cylinder: { width: 188, height: 70 },
  manual: { width: 200, height: 60 },
  predefined: { width: 196, height: 60 },
}

const BAR = 10

type Point = { x: number; y: number }

// How far a hexagon's points or a trapezoid's bottom corners step in, kept modest on tall nodes.
const slant = (height: number) => Math.min(height * 0.3, 20)
// How far a predefined process's side bars sit in from its sides, closer on small icons.
export const bar = (width: number) => Math.min(width * 0.12, BAR)
// The depth of a cylinder's end ellipses, shallower on small icons.
const LID = 7
export const lid = (height: number) => Math.min(height * 0.15, LID)

type Box = { left: number; top: number; width: number; height: number }
export type Face = { chip: { left: number; top: number; size: number; radius: number; icon: number }; text: Box; centred: boolean }

const CHIP = { size: 26, radius: 7, icon: 16 }
const DIAMOND_CHIP = { size: 24, radius: 6.5, icon: 15 }
// From the shape's side at mid-height to the chip, and from the chip's left edge to the name.
const CHIP_INSET = 13
const NAME_OFFSET = 36
// Two 15px lines of name over a 14px detail line.
const TEXT_HEIGHT = 44
// A 30px rise would push the chip's corners through the diamond's line; 24px keeps them inside it.
const DIAMOND_CHIP_RISE = 24
const DIAMOND_NAME = { drop: 15, width: 112, height: 16 }

// Where the text stops on the right: short of the round end, the side, a bar, or a port's name inside the shape.
const TEXT_RIGHT: Record<Exclude<ShapeKind, "decision">, number> = {
  terminator: 26,
  process: CHIP_INSET,
  cylinder: CHIP_INSET,
  predefined: BAR + CHIP_INSET,
  // A gate's pass is named 12px in from its point, and its fail beside the handle at three quarters of its width.
  preparation: 46,
  // A human's answered is the longest name, and its timeout sits at three quarters of its width.
  manual: 64,
}

// Where a Node's chip and text sit in its shape: the one geometry NodeCard draws and the tests check.
export function face(kind: ShapeKind): Face {
  const { width, height } = SIZE[kind]
  if (kind === "decision") {
    const chip = { left: (width - DIAMOND_CHIP.size) / 2, top: height / 2 - DIAMOND_CHIP_RISE - DIAMOND_CHIP.size / 2, ...DIAMOND_CHIP }
    const text = { left: (width - DIAMOND_NAME.width) / 2, top: height / 2 + DIAMOND_NAME.drop - DIAMOND_NAME.height / 2, width: DIAMOND_NAME.width, height: DIAMOND_NAME.height }

    return { chip, text, centred: true }
  }
  // Past a hexagon's point, a trapezoid's slant at mid-height, or a subflow's bar.
  const past = kind === "preparation" ? slant(height) : kind === "manual" ? slant(height) / 2 : kind === "predefined" ? BAR : 0
  // A cylinder's face sits lower, under its lid.
  const drop = kind === "cylinder" ? 4 : 0
  const chip = { left: CHIP_INSET + past, top: (height - CHIP.size) / 2 + drop, ...CHIP }
  const left = chip.left + NAME_OFFSET

  return { chip, text: { left, top: (height - TEXT_HEIGHT) / 2 + drop, width: width - TEXT_RIGHT[kind] - left, height: TEXT_HEIGHT }, centred: false }
}

// How far in from the box's left and right sides the shape's edge is at mid-height, where the side handles sit.
export function sideInset(kind: ShapeKind, size: Size): number {
  return kind === "manual" ? slant(size.height) / 2 : 0
}

const f = (n: number) => +n.toFixed(2)
const poly = (points: Point[]) => `M ${points.map(p => `${f(p.x)} ${f(p.y)}`).join(" L ")} Z`

// A corner can round no further than half the box's shorter side.
const clamp = (radius: number, w: number, h: number) => Math.max(0, Math.min(radius, w / 2, h / 2))

// A box with its corners rounded to a radius; square corners stay a plain polygon.
function box(l: number, t: number, r: number, b: number, radius: number): string {
  const c = clamp(radius, r - l, b - t)
  if (c === 0) return poly([{ x: l, y: t }, { x: r, y: t }, { x: r, y: b }, { x: l, y: b }])
  const arc = (x: number, y: number) => `A ${f(c)} ${f(c)} 0 0 1 ${f(x)} ${f(y)}`

  return `M ${f(l + c)} ${f(t)} H ${f(r - c)} ${arc(r, t + c)} V ${f(b - c)} ${arc(r - c, b)} H ${f(l + c)} ${arc(l, b - c)} V ${f(t + c)} ${arc(l + c, t)} Z`
}

// The shape's outline, and any inner lines, drawn inset by half the stroke so it isn't clipped by the box; the radius rounds a box's corners.
export function outline(kind: ShapeKind, size: Size, stroke: number, radius = 0): { outline: string; details: string[] } {
  const i = stroke / 2
  const [l, t, r, b] = [i, i, size.width - i, size.height - i]
  const w = r - l
  const h = b - t
  const midY = t + h / 2
  const midX = l + w / 2

  switch (kind) {
    case "process":
      return { outline: box(l, t, r, b, radius), details: [] }
    case "predefined":
      return {
        outline: box(l, t, r, b, radius),
        details: [`M ${f(bar(size.width))} ${f(t)} V ${f(b)}`, `M ${f(size.width - bar(size.width))} ${f(t)} V ${f(b)}`],
      }
    case "terminator": {
      const rad = h / 2
      return {
        outline: `M ${f(l + rad)} ${f(t)} H ${f(r - rad)} A ${f(rad)} ${f(rad)} 0 0 1 ${f(r - rad)} ${f(b)} H ${f(l + rad)} A ${f(rad)} ${f(rad)} 0 0 1 ${f(l + rad)} ${f(t)} Z`,
        details: [],
      }
    }
    case "preparation": {
      const k = slant(size.height)
      return {
        outline: poly([{ x: l + k, y: t }, { x: r - k, y: t }, { x: r, y: midY }, { x: r - k, y: b }, { x: l + k, y: b }, { x: l, y: midY }]),
        details: [],
      }
    }
    case "decision":
      return { outline: poly([{ x: midX, y: t }, { x: r, y: midY }, { x: midX, y: b }, { x: l, y: midY }]), details: [] }
    case "manual": {
      const k = slant(size.height)
      return { outline: poly([{ x: l, y: t }, { x: r, y: t }, { x: r - k, y: b }, { x: l + k, y: b }]), details: [] }
    }
    case "cylinder": {
      const ry = lid(size.height)
      const rx = w / 2
      const arc = (x: number, y: number) => `A ${f(rx)} ${f(ry)} 0 0 0 ${f(x)} ${f(y)}`
      return {
        outline: `M ${f(l)} ${f(t + ry)} V ${f(b - ry)} ${arc(r, b - ry)} V ${f(t + ry)} ${arc(l, t + ry)} Z`,
        // The near rim of the lid, which makes it read as a cylinder rather than a rounded box.
        details: [`M ${f(l)} ${f(t + ry)} ${arc(r, t + ry)}`],
      }
    }
  }
}

// Whether a point lies inside the shape drawn in a box of this size: the definition the outline draws.
export function contains(kind: ShapeKind, size: Size, p: Point, radius = 0): boolean {
  const { width: w, height: h } = size
  if (p.x < 0 || p.x > w || p.y < 0 || p.y > h) return false
  const dy = Math.abs(p.y - h / 2)

  switch (kind) {
    case "process":
    case "predefined": {
      // In a corner's square, the point must lie within the corner's arc.
      const c = clamp(radius, w, h)
      const dx = Math.max(c - p.x, p.x - (w - c), 0)
      const dyc = Math.max(c - p.y, p.y - (h - c), 0)
      return dx === 0 || dyc === 0 || Math.hypot(dx, dyc) <= c
    }
    case "terminator": {
      const rad = h / 2
      const cx = Math.min(Math.max(p.x, rad), w - rad)
      return Math.hypot(p.x - cx, p.y - rad) <= rad
    }
    case "preparation": {
      const edge = slant(h) * (dy / (h / 2))
      return p.x >= edge && p.x <= w - edge
    }
    case "decision":
      return Math.abs(p.x - w / 2) / (w / 2) + dy / (h / 2) <= 1
    case "manual": {
      const edge = slant(h) * (p.y / h)
      return p.x >= edge && p.x <= w - edge
    }
    case "cylinder": {
      const ry = lid(h)
      const bulge = ry * Math.sqrt(Math.max(0, 1 - ((p.x - w / 2) / (w / 2)) ** 2))
      return p.y >= ry - bulge && p.y <= h - ry + bulge
    }
  }
}

// A Run's pip is 18px across.
export const PIP_RADIUS = 9
// A human's timeout handle sits this far along the top edge, left of the corner the pip takes.
export const TIMEOUT_AT = 0.75
// React Flow's handle is 6px square.
export const HANDLE = 6

// Where a Run's pip is centred: on the shape's top-right corner, where the shape still is.
export function pipAt(kind: ShapeKind, { width: w, height: h }: Size): Point {
  switch (kind) {
    case "terminator":
      return { x: w - (h / 2 - 6), y: 0 }
    case "preparation":
      return { x: w - slant(h) - 2, y: 0 }
    case "decision":
      return { x: 0.75 * w + 6, y: 0.25 * h - 6 }
    default:
      return { x: w - 8, y: 0 }
  }
}
