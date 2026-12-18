import type { NodeType } from "@fl0/graph"

// The standard flowchart symbol for each Node type, so a Flow reads as a flow diagram.
export type ShapeKind = "terminator" | "process" | "preparation" | "decision" | "cylinder" | "manual" | "predefined"

export const SHAPES: Record<NodeType, { kind: ShapeKind; dashed: boolean }> = {
  trigger: { kind: "terminator", dashed: false },
  agent: { kind: "process", dashed: false },
  script: { kind: "process", dashed: false },
  gate: { kind: "preparation", dashed: false },
  decision: { kind: "decision", dashed: false },
  store: { kind: "cylinder", dashed: false },
  human: { kind: "manual", dashed: true },
  subflow: { kind: "predefined", dashed: true },
  end: { kind: "terminator", dashed: false },
}

// Width given to a node's label; narrow shapes get less so the whole node stays within the 300px grid of flows/.
export const CONTENT_WIDTH: Record<ShapeKind, number> = {
  terminator: 150,
  process: 168,
  preparation: 160,
  decision: 110,
  cylinder: 168,
  manual: 140,
  predefined: 156,
}

const PAD_X = 12
// Room above and below the content for the name of a port on the top or bottom side.
const PAD_Y = 16
// Room beside the content for the name of the port on the right side.
const GUTTER = 26
const BAR = 10

type Size = { width: number; height: number }
type Point = { x: number; y: number }

// How far a hexagon's points or a trapezoid's bottom corners step in, kept modest on tall nodes.
const slant = (height: number) => Math.min(height * 0.3, 20)
// How far a predefined process's side bars sit in from its sides, closer on small icons.
export const bar = (width: number) => Math.min(width * 0.12, BAR)
// The depth of a cylinder's end ellipses, shallower on small icons.
const LID = 7
export const lid = (height: number) => Math.min(height * 0.15, LID)

// The node's outer size for content of this size, and where the content's top sits, so the content fits inside the shape.
export function frame(kind: ShapeKind, content: Size): Size & { contentY: number } {
  const { width: cw, height: ch } = content
  const h = ch + 2 * PAD_Y
  switch (kind) {
    case "process":
      return { width: cw + 2 * GUTTER, height: h, contentY: PAD_Y }
    case "predefined":
      return { width: cw + 2 * (BAR + GUTTER), height: h, contentY: PAD_Y }
    case "terminator": {
      // Its only port is on the right, in the round end, so it needs no room above or below.
      const slim = ch + 20

      return { width: cw + slim, height: slim, contentY: 10 }
    }
    case "manual":
      // A human's answered port has the longest name, so it gets the most room.
      return { width: cw + 2 * slant(h) + 2 * GUTTER + 8, height: h, contentY: PAD_Y }
    case "preparation":
      // The slant already keeps the content off the sides, so the port's name needs less room than in a box.
      return { width: cw + 2 * slant(h) + 2 * GUTTER - 12, height: h, contentY: PAD_Y }
    case "decision":
      // A box of half the diamond's width and height fits inside it; the padding keeps the corners off the edges.
      return { width: 2 * cw + 2 * PAD_X, height: 2 * ch + 2 * PAD_Y, contentY: ch / 2 + PAD_Y }
    case "cylinder":
      // The lid's far rim and near rim sit above the content, its bottom curve below.
      return { width: cw + 2 * GUTTER, height: ch + PAD_Y + 3 * LID, contentY: 2 * LID + PAD_Y / 2 }
  }
}

// How far in from the box's left and right sides the shape's edge is at mid-height, where the side handles sit.
export function sideInset(kind: ShapeKind, size: Size): number {
  return kind === "manual" ? slant(size.height) / 2 : 0
}

const f = (n: number) => +n.toFixed(2)
const poly = (points: Point[]) => `M ${points.map(p => `${f(p.x)} ${f(p.y)}`).join(" L ")} Z`

// The shape's outline, and any inner lines, drawn inset by half the stroke so it isn't clipped by the box.
export function outline(kind: ShapeKind, size: Size, stroke: number): { outline: string; details: string[] } {
  const i = stroke / 2
  const [l, t, r, b] = [i, i, size.width - i, size.height - i]
  const w = r - l
  const h = b - t
  const midY = t + h / 2
  const midX = l + w / 2

  switch (kind) {
    case "process":
      return { outline: poly([{ x: l, y: t }, { x: r, y: t }, { x: r, y: b }, { x: l, y: b }]), details: [] }
    case "predefined":
      return {
        outline: poly([{ x: l, y: t }, { x: r, y: t }, { x: r, y: b }, { x: l, y: b }]),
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
export function contains(kind: ShapeKind, size: Size, p: Point): boolean {
  const { width: w, height: h } = size
  if (p.x < 0 || p.x > w || p.y < 0 || p.y > h) return false
  const dy = Math.abs(p.y - h / 2)

  switch (kind) {
    case "process":
    case "predefined":
      return true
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
