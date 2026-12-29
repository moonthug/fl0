import { isSwitch, portsOf, type FlowNode, type NodeType, type PortSource } from "@fl0/graph"
import { linesOf } from "./textLines.ts"

// The standard flowchart symbol for each Node type, so a Flow reads as a flow diagram.
export type ShapeKind = "terminator" | "process" | "preparation" | "decision" | "switch" | "cylinder" | "manual" | "predefined"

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

// What a Node is drawn as: its type's symbol, but a switch is a card, as a diamond has no room for a row per case.
export const shapeOf = (node: PortSource): ShapeKind => (isSwitch(node) ? "switch" : SHAPES[node.type].kind)

// A box's corner radius at node size, so an agent and a script, both a process, differ without colour.
export const CORNER: Partial<Record<NodeType, number>> = { agent: 14, script: 3, subflow: 5 }

export type Size = { width: number; height: number }
type Drawn = PortSource & Pick<FlowNode, "label">

// Each shape's size for a short name; none is wider than 200px on the shipped Flows' 300px grid.
// A decision is a small diamond in the middle of its box, which keeps room at its sides for the name above it.
export const SIZE: Record<ShapeKind, Size> = {
  terminator: { width: 188, height: 80 },
  process: { width: 188, height: 80 },
  preparation: { width: 196, height: 80 },
  decision: { width: 176, height: 80 },
  switch: { width: 192, height: 128 },
  cylinder: { width: 188, height: 80 },
  manual: { width: 200, height: 80 },
  predefined: { width: 196, height: 80 },
}

type Step = { height: number; lines: number }

// The heights a shape grows through, and the lines of name each holds; four is the most any Node shows.
const STEPS: Step[] = [{ height: 80, lines: 2 }, { height: 112, lines: 4 }]
// A decision's name is outside its diamond, so it never grows.
const DIAMOND_STEPS: Step[] = [{ height: 80, lines: 4 }]
// A switch's heights are its header's: its rows come below.
const SWITCH_STEPS: Step[] = [{ height: 64, lines: 2 }, { height: 96, lines: 4 }]
export const stepsOf = (kind: ShapeKind): Step[] => (kind === "decision" ? DIAMOND_STEPS : kind === "switch" ? SWITCH_STEPS : STEPS)

// Two grid squares a row, so each case's Edge leaves on the grid and can run straight to a Node on it.
export const ROW = 32
const SWITCH_CORNER = 10

// How tall a Node is drawn, and the lines of name it shows: the first step its whole name fits, else the tallest.
export function fit(kind: ShapeKind, label: string): Step {
  const steps = stepsOf(kind)

  return steps.find(s => linesOf(label, face(kind, s.height).text.width) <= s.lines) ?? steps.at(-1)!
}

export function nodeSize(node: Drawn): Size {
  const kind = shapeOf(node)
  const { height } = fit(kind, node.label)

  return { width: SIZE[kind].width, height: kind === "switch" ? height + ROW * portsOf(node).length : height }
}

// Where a switch's nth row starts, from its card's top.
export const rowTop = (node: Drawn, index: number) => fit("switch", node.label).height + ROW * index

// From a Node's saved y down to its middle, where its Edges meet it: whole grid squares, so a Node on the grid has its middle on it too, however tall it is drawn.
export const middleOf = (type: NodeType) => (type === "decision" ? 48 : 32)

// How far above its saved y a Node is drawn: it grows from its middle, so a longer name never bends an Edge that was straight.
export function rise(node: Drawn): number {
  return nodeSize(node).height / 2 - middleOf(node.type)
}

const BAR = 10

type Point = { x: number; y: number }

// How far a hexagon's points or a trapezoid's bottom corners step in, kept modest on tall nodes.
const slant = (height: number) => Math.min(height * 0.3, 18)
// How far a predefined process's side bars sit in from its sides, closer on small icons.
export const bar = (width: number) => Math.min(width * 0.12, BAR)
// The depth of a cylinder's end ellipses, shallower on small icons.
const LID = 7
export const lid = (height: number) => Math.min(height * 0.15, LID)

type Box = { left: number; top: number; width: number; height: number }
export type Face = { chip: { left: number; top: number; size: number; radius: number; icon: number }; text: Box; centred: boolean }

const CHIP = { size: 26, radius: 7, icon: 16 }
const DIAMOND_CHIP = { size: 28, radius: 7, icon: 17 }
// From the shape's side at mid-height to the chip, and from the chip's left edge to the name.
const CHIP_INSET = 13
const NAME_OFFSET = 36
const NAME_LINE = 15
const DETAIL_LINE = 14
// A decision's name keeps this far in from its box's sides, and this far off its diamond.
const DIAMOND_NAME = { inset: 8, gap: 6 }

// The room a decision's name takes above its diamond, or below it when its no leaves from the top.
export function nameRoom(node: Drawn): number {
  if (shapeOf(node) !== "decision") return 0
  const { text } = face("decision")

  return Math.min(linesOf(node.label, text.width), fit("decision", node.label).lines) * NAME_LINE + DIAMOND_NAME.gap
}

// Where the text stops on the right: short of the round end, the side, a bar, or a port's name inside the shape.
const TEXT_RIGHT: Record<Exclude<ShapeKind, "decision">, number> = {
  terminator: 26,
  process: CHIP_INSET,
  switch: CHIP_INSET,
  cylinder: CHIP_INSET,
  predefined: BAR + CHIP_INSET,
  // A gate's pass is named 12px in from its point, and its fail beside the handle at three quarters of its width.
  preparation: 46,
  // A human's answered is the longest name, and its timeout sits at three quarters of its width.
  manual: 64,
}

// Where a Node's chip and text sit in its shape at one of its heights: the one geometry NodeCard draws and the tests check.
// A switch's is in its header, so its height here is the header's.
export function face(kind: ShapeKind, height = stepsOf(kind)[0]!.height): Face {
  const { width } = SIZE[kind]
  const nameHeight = stepsOf(kind).find(s => s.height === height)!.lines * NAME_LINE
  if (kind === "decision") {
    const chip = { left: (width - DIAMOND_CHIP.size) / 2, top: (height - DIAMOND_CHIP.size) / 2, ...DIAMOND_CHIP }
    const text = { left: DIAMOND_NAME.inset, top: -nameHeight - DIAMOND_NAME.gap, width: width - 2 * DIAMOND_NAME.inset, height: nameHeight }

    return { chip, text, centred: true }
  }
  // Past a hexagon's point, a trapezoid's slant at mid-height, or a subflow's bar.
  const past = kind === "preparation" ? slant(height) : kind === "manual" ? slant(height) / 2 : kind === "predefined" ? BAR : 0
  // A cylinder's face sits lower, under its lid.
  const drop = kind === "cylinder" ? 4 : 0
  const chip = { left: CHIP_INSET + past, top: (height - CHIP.size) / 2 + drop, ...CHIP }
  const left = chip.left + NAME_OFFSET
  const textHeight = nameHeight + DETAIL_LINE

  return { chip, text: { left, top: (height - textHeight) / 2 + drop, width: width - TEXT_RIGHT[kind] - left, height: textHeight }, centred: false }
}

// How far a diamond's side points are from its middle: it is as wide as it is tall, in the middle of its box.
export const diamondReach = ({ width, height }: Size) => Math.min(width, height) / 2

// How far in from the box's left and right sides the shape's edge is at mid-height, where the side handles sit.
export function sideInset(kind: ShapeKind, size: Size): number {
  if (kind === "decision") return size.width / 2 - diamondReach(size)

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

// How far from each point of a diamond its rounding starts, as a share of its side.
const SOFT = 0.14

// A diamond with its four points rounded.
function softDiamond(x: number, y: number, reach: number): string {
  const c = reach * SOFT
  const corner = (px: number, py: number, qx: number, qy: number, ex: number, ey: number) => `L ${f(px)} ${f(py)} Q ${f(qx)} ${f(qy)} ${f(ex)} ${f(ey)}`

  return [
    `M ${f(x - c)} ${f(y - reach + c)} Q ${f(x)} ${f(y - reach)} ${f(x + c)} ${f(y - reach + c)}`,
    corner(x + reach - c, y - c, x + reach, y, x + reach - c, y + c),
    corner(x + c, y + reach - c, x, y + reach, x - c, y + reach - c),
    corner(x - reach + c, y + c, x - reach, y, x - reach + c, y - c),
    "Z",
  ].join(" ")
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
    case "switch":
      return { outline: box(l, t, r, b, SWITCH_CORNER), details: [] }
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
    case "decision": {
      const reach = Math.min(w, h) / 2
      return { outline: softDiamond(midX, midY, reach), details: [] }
    }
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
    case "switch":
    case "predefined": {
      // In a corner's square, the point must lie within the corner's arc.
      const c = clamp(kind === "switch" ? SWITCH_CORNER : radius, w, h)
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
      return Math.abs(p.x - w / 2) + dy <= diamondReach(size)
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
      return { x: w / 2 + h / 4 + 6, y: h / 4 - 6 }
    default:
      return { x: w - 8, y: 0 }
  }
}
