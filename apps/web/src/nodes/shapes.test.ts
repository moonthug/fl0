import { NODE_TYPES } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { CORNER, HANDLE, PIP_RADIUS, SHAPES, SIZE, TIMEOUT_AT, contains, face, fit, lid, nameRoom, nodeSize, outline, pipAt, rise, sideInset, stepsOf, type ShapeKind } from "./shapes.ts"

const KINDS = Object.keys(SIZE) as ShapeKind[]
// Every shape at every height it is drawn.
const DRAWN = KINDS.flatMap(kind => stepsOf(kind).map(s => ({ kind, height: s.height, lines: s.lines, size: { width: SIZE[kind].width, height: s.height } })))

describe("SHAPES", () => {
  it("gives every node type its flowchart symbol", () => {
    expect(Object.keys(SHAPES).sort()).toEqual([...NODE_TYPES].sort())
    expect(SHAPES.trigger.kind).toBe("terminator")
    expect(SHAPES.agent.kind).toBe("process")
    expect(SHAPES.script.kind).toBe("process")
    expect(SHAPES.gate.kind).toBe("preparation")
    expect(SHAPES.decision.kind).toBe("decision")
    expect(SHAPES.store.kind).toBe("cylinder")
    expect(SHAPES.human.kind).toBe("manual")
    expect(SHAPES.subflow.kind).toBe("predefined")
    expect(SHAPES.end.kind).toBe("terminator")
  })

  it("dashes no type, so a dash is left to mean a failure or timeout Edge", () => {
    for (const type of NODE_TYPES) expect(SHAPES[type]).not.toHaveProperty("dashed")
  })

  it("tells an agent, a script and a subflow apart by their corners", () => {
    expect(CORNER).toEqual({ agent: 14, script: 3, subflow: 5 })
  })
})

describe("SIZE", () => {
  it("gives each shape its size for a short name", () => {
    expect(SIZE).toEqual({
      terminator: { width: 188, height: 80 },
      process: { width: 188, height: 80 },
      preparation: { width: 196, height: 80 },
      decision: { width: 176, height: 80 },
      switch: { width: 192, height: 128 },
      cylinder: { width: 188, height: 80 },
      manual: { width: 200, height: 80 },
      predefined: { width: 196, height: 80 },
    })
  })

  it("steps a hexagon's points in 18px and a trapezoid's corners 18px, and gives a cylinder a 7px lid", () => {
    expect(outline("preparation", SIZE.preparation, 0).outline).toContain("M 18 0 L 178 0 L 196 40")
    expect(outline("manual", SIZE.manual, 0).outline).toBe("M 0 0 L 200 0 L 182 80 L 18 80 Z")
    expect(sideInset("manual", SIZE.manual)).toBe(9)
    expect(lid(SIZE.cylinder.height)).toBe(7)
  })
})

describe("a Node's height", () => {
  const LONG = "Read the ticket and decide whether it says enough to build from"

  it("puts every shape's middle on the 16px grid at every height, and holds four lines at its tallest", () => {
    for (const type of NODE_TYPES) for (const label of ["a", LONG]) expect((nodeSize({ type, label }).height / 2 - rise({ type, label })) % 16, type).toBe(0)
    for (const kind of KINDS) expect(stepsOf(kind).at(-1)!.lines, kind).toBe(4)
  })

  it("grows only when the name needs the room", () => {
    expect(nodeSize({ type: "agent", label: "Build it" })).toEqual({ width: 188, height: 80 })
    expect(nodeSize({ type: "agent", label: LONG })).toEqual({ width: 188, height: 112 })
    // A decision keeps its size, and takes room above it for its name instead.
    expect(fit("decision", LONG.repeat(3))).toEqual({ height: 80, lines: 4 })
    expect(nameRoom({ type: "decision", label: "Clear enough?" })).toBe(21)
    expect(nameRoom({ type: "decision", label: LONG.repeat(3) })).toBe(66)
    expect(nameRoom({ type: "agent", label: LONG })).toBe(0)
  })

  it("grows from the middle, so its Edges stay where they are", () => {
    for (const type of NODE_TYPES) {
      const middle = (label: string) => nodeSize({ type, label }).height / 2 - rise({ type, label })
      expect(middle(LONG), type).toBe(middle("a"))
    }
  })
})

const corners = (b: { left: number; top: number; width: number; height: number }) => [
  { x: b.left, y: b.top },
  { x: b.left + b.width, y: b.top },
  { x: b.left, y: b.top + b.height },
  { x: b.left + b.width, y: b.top + b.height },
]
// The tightest corner a box of each kind is drawn with.
const RADIUS: Partial<Record<ShapeKind, number>> = { process: 14, predefined: 5 }

describe("face", () => {
  it.each(DRAWN)("puts the $kind's chip inside the shape at $height px", ({ kind, height, size }) => {
    const { chip } = face(kind, height)
    for (const c of corners({ ...chip, width: chip.size, height: chip.size })) expect(contains(kind, size, c, RADIUS[kind]), JSON.stringify(c)).toBe(true)
  })

  it.each(DRAWN.filter(d => d.kind !== "decision"))("puts the $kind's text box inside the shape at $height px, 36px right of the chip's left edge and centred on it", ({ kind, height, lines, size }) => {
    const { chip, text } = face(kind, height)
    for (const c of corners(text)) expect(contains(kind, size, c, RADIUS[kind]), JSON.stringify(c)).toBe(true)
    expect(text.left).toBe(chip.left + 36)
    expect(text.top + text.height / 2).toBe(chip.top + chip.size / 2)
    // The name's lines and a detail line.
    expect(text.height).toBe(lines * 15 + 14)
    expect(text.width).toBeGreaterThanOrEqual(78)
  })

  it("puts a 26px chip 13px in from the shape's side at mid-height, past a point, a slant or a bar", () => {
    const left = Object.fromEntries(KINDS.filter(k => k !== "decision").map(k => [k, face(k).chip.left]))
    expect(left).toEqual({ terminator: 13, process: 13, preparation: 31, switch: 13, cylinder: 13, manual: 22, predefined: 23 })
    for (const kind of KINDS.filter(k => k !== "decision")) {
      expect(face(kind).chip).toMatchObject({ size: 26, radius: 7, icon: 16 })
      expect(face(kind).chip.top).toBe((stepsOf(kind)[0]!.height - 26) / 2 + (kind === "cylinder" ? 4 : 0))
    }
  })

  it.each(DRAWN.filter(d => d.kind === "decision"))("centres a diamond's chip in it, and its whole name above it, at $height px", ({ height, lines }) => {
    const { chip, text, centred } = face("decision", height)
    expect(centred).toBe(true)
    expect(chip).toMatchObject({ size: 28, radius: 7, icon: 17 })
    expect(chip.left + chip.size / 2).toBe(88)
    expect(chip.top + chip.size / 2).toBe(height / 2)
    expect(text.top + text.height).toBeLessThan(0)
    expect(text.left + text.width / 2).toBe(88)
    expect(text.height).toBe(lines * 15)
  })

  it("keeps the text clear of the port names drawn inside the shape", () => {
    // 9px mono is 5.4px a letter; a side handle is 6px wide and its name 3px from it, 12px on a point.
    const named = { preparation: SIZE.preparation.width - 3 - 12 - 4 * 5.4, manual: SIZE.manual.width - 9 - 3 - 3 - 8 * 5.4 }
    expect(face("preparation").text.left + face("preparation").text.width).toBeLessThanOrEqual(named.preparation)
    expect(face("manual").text.left + face("manual").text.width).toBeLessThanOrEqual(named.manual)
    // A gate's fail and a human's timeout sit at three quarters of the width, their names beside them.
    expect(face("preparation").text.left + face("preparation").text.width).toBeLessThanOrEqual(0.75 * SIZE.preparation.width + 3)
    expect(face("manual").text.left + face("manual").text.width).toBeLessThanOrEqual(0.75 * SIZE.manual.width + 3)
  })
})

describe.each(DRAWN)("$kind at $height px", ({ kind, size: box }) => {

  it("puts the side handles on the shape's edge at mid-height", () => {
    const inset = sideInset(kind, box)
    const y = box.height / 2
    expect(contains(kind, box, { x: inset, y })).toBe(true)
    expect(contains(kind, box, { x: inset - 1, y })).toBe(false)
    expect(contains(kind, box, { x: box.width - inset, y })).toBe(true)
    expect(contains(kind, box, { x: box.width - inset + 1, y })).toBe(false)
  })

  it("puts the bottom handles on the shape's edge", () => {
    expect(contains(kind, box, { x: box.width / 2, y: box.height })).toBe(true)
    expect(contains(kind, box, { x: box.width / 2, y: box.height + 1 })).toBe(false)
  })

  it("leaves at least 100px between nodes on the 300px grid", () => {
    expect(box.width).toBeLessThanOrEqual(200)
  })

  it("draws a closed outline with real numbers, at node and icon size", () => {
    for (const size of [{ width: 200, height: 60 }, { width: 28, height: 20 }]) {
      const { outline: path, details } = outline(kind, size, 2)
      expect(path).toMatch(/^M .* Z$/)
      for (const d of [path, ...details]) expect(d).not.toMatch(/NaN|Infinity/)
    }
  })
})

describe("outline", () => {
  it("draws a diamond as wide as it is tall in the middle of its box, its points rounded", () => {
    expect(outline("decision", { width: 100, height: 60 }, 2).outline).toBe("M 45.94 5.06 Q 50 1 54.06 5.06 L 74.94 25.94 Q 79 30 74.94 34.06 L 54.06 54.94 Q 50 59 45.94 54.94 L 25.06 34.06 Q 21 30 25.06 25.94 Z")
  })

  it("draws a predefined process's side bars inside its box", () => {
    expect(outline("predefined", { width: 100, height: 40 }, 2).details).toEqual(["M 10 1 V 39", "M 90 1 V 39"])
  })

  it("narrows a manual operation towards its bottom", () => {
    expect(outline("manual", { width: 100, height: 40 }, 2).outline).toBe("M 1 1 L 99 1 L 87 39 L 13 39 Z")
  })
})

describe.each(["process", "predefined"] as const)("a rounded %s", kind => {
  const size = { width: 100, height: 60 }

  it("draws its corners as arcs of the radius, inset by half the stroke", () => {
    expect(outline(kind, size, 2, 14).outline).toBe(
      "M 15 1 H 85 A 14 14 0 0 1 99 15 V 45 A 14 14 0 0 1 85 59 H 15 A 14 14 0 0 1 1 45 V 15 A 14 14 0 0 1 15 1 Z",
    )
  })

  it("stays square without a radius", () => {
    expect(outline(kind, size, 2).outline).toBe("M 1 1 L 99 1 L 99 59 L 1 59 Z")
    expect(contains(kind, size, { x: 0, y: 0 })).toBe(true)
  })

  it("never rounds further than half its shorter side", () => {
    expect(outline(kind, { width: 40, height: 20 }, 0, 50).outline).toContain("A 10 10 ")
  })

  it("holds what the rounded outline holds: not the box's corners, but its centre and its sides", () => {
    for (const corner of [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }, { x: 3, y: 3 }]) {
      expect(contains(kind, size, corner, 14), JSON.stringify(corner)).toBe(false)
    }
    for (const inside of [{ x: 50, y: 30 }, { x: 0, y: 30 }, { x: 100, y: 30 }, { x: 50, y: 0 }, { x: 50, y: 60 }, { x: 5, y: 5 }]) {
      expect(contains(kind, size, inside, 14), JSON.stringify(inside)).toBe(true)
    }
  })
})

describe("pipAt", () => {
  it("sits a Run's pip on each shape's top-right corner", () => {
    expect(pipAt("process", SIZE.process)).toEqual({ x: 180, y: 0 })
    expect(pipAt("cylinder", SIZE.cylinder)).toEqual({ x: 180, y: 0 })
    // On the round end, inside the point, on the upper-right edge.
    expect(pipAt("terminator", SIZE.terminator)).toEqual({ x: 154, y: 0 })
    expect(pipAt("preparation", SIZE.preparation)).toEqual({ x: 176, y: 0 })
    expect(pipAt("decision", SIZE.decision)).toEqual({ x: 114, y: 14 })
  })

  it("puts a human's pip on its corner like a box's, where the ticket puts it", () => {
    expect(pipAt("manual", SIZE.manual)).toEqual({ x: SIZE.manual.width - 8, y: 0 })
  })

  it("keeps a human's pip clear of its timeout handle", () => {
    const pipLeft = pipAt("manual", SIZE.manual).x - PIP_RADIUS
    const handleRight = TIMEOUT_AT * SIZE.manual.width + HANDLE / 2
    expect(pipLeft - handleRight).toBeGreaterThanOrEqual(4)
  })
})
