import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { NODE_TYPES } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { bar, contains, lid, SHAPES } from "../nodes/shapes.ts"
import { typeName } from "../nodes/typeName.ts"
import { CHIP, chipBox, chipOf, MINI_CORNER, Palette, SHAPE, STROKE, strokeOf } from "./Palette.tsx"

const markup = renderToStaticMarkup(createElement(Palette, { onAdd: () => {}, onAddNote: () => {} }))

// One row's button, from its opening tag to its close.
function row(type: string): string {
  const start = markup.indexOf(`aria-label="Add ${type} node"`)
  expect(start).toBeGreaterThan(-1)
  return markup.slice(start, markup.indexOf("</button>", start))
}

// The shape wrapper's inner markup, up to the span that closes it.
function shapeWrapper(html: string): { open: string; inner: string } {
  const at = html.indexOf('data-testid="palette-shape"')
  expect(at).toBeGreaterThan(-1)
  const tagStart = html.lastIndexOf("<span", at)
  const tagEnd = html.indexOf(">", at) + 1
  return { open: html.slice(tagStart, tagEnd), inner: html.slice(tagEnd, html.indexOf("</span>", tagEnd)) }
}

describe("Palette chip geometry", () => {
  const box = (type: (typeof NODE_TYPES)[number]) => {
    const { left, top } = chipBox(SHAPES[type].kind)
    const { size } = chipOf(SHAPES[type].kind)
    return { left, top, right: left + size, bottom: top + size }
  }

  it("is a 20px chip with a 13px icon", () => expect(CHIP).toEqual({ size: 20, radius: 5.5, icon: 13 }))

  it.each(NODE_TYPES)("%s chip sits inside its outline, clear of the line", type => {
    const margin = strokeOf(type)
    const { left, top, right, bottom } = box(type)
    const corners = [{ x: left - margin, y: top - margin }, { x: right + margin, y: top - margin }, { x: right + margin, y: bottom + margin }, { x: left - margin, y: bottom + margin }]
    for (const corner of corners) expect(contains(SHAPES[type].kind, SHAPE, corner, MINI_CORNER[type]), JSON.stringify(corner)).toBe(true)
  })

  it.each(NODE_TYPES)("%s chip is centred, a cylinder's 3px lower, under its lid", type => {
    const { left, top, right } = box(type)
    const kind = SHAPES[type].kind
    expect(left).toBe(kind === "decision" ? 22 : 21)
    expect(top).toBe(kind === "cylinder" ? 14 : kind === "decision" ? 12 : 11)
    // The lid's near rim is lowest mid-width, at the top inset plus the lid's full depth.
    if (kind === "cylinder") expect(top).toBeGreaterThanOrEqual(strokeOf(type) / 2 + 2 * lid(SHAPE.height))
    if (kind === "predefined") {
      expect(left).toBeGreaterThanOrEqual(bar(SHAPE.width))
      expect(right).toBeLessThanOrEqual(SHAPE.width - bar(SHAPE.width))
    }
  })
})

describe("Palette rows", () => {
  it("names each type, and the note, with a capital letter", () => {
    expect([...markup.matchAll(/font-semibold">([^<]+)</g)].map(m => m[1])).toEqual(["Trigger", "Agent", "Script", "Gate", "Decision", "Store", "Human", "Subflow", "End", "Note"])
  })

  it.each(NODE_TYPES)("%s draws its icon in a chip of its hue inside the shape, not beside the name", type => {
    const html = row(type)
    const { inner } = shapeWrapper(html)
    const { left, top } = chipBox(SHAPES[type].kind)
    expect(inner).toMatch(new RegExp(`<span class="[^"]*\\bbg-node-${type}\\b[^"]*"`))
    const { size, radius, icon } = chipOf(SHAPES[type].kind)
    expect(inner).toContain(`style="width:${size}px;height:${size}px;border-radius:${radius}px;left:${left}px;top:${top}px"`)
    expect(inner).toMatch(new RegExp(`<svg[^>]*width="${icon}"`))
    // The NodeShape svg and the chip's icon.
    expect(html.match(/<svg/g)).toHaveLength(2)

    const name = html.match(/<span class="[^"]*font-semibold[^"]*">([\s\S]*?)<\/span>/)
    expect(name?.[1]).toBe(typeName(type))
  })

  it("gives every row's shape the same size", () => {
    const sizes = new Set(NODE_TYPES.map(type => shapeWrapper(row(type)).open.match(/style="([^"]*)"/)?.[1]))
    expect(sizes).toEqual(new Set([`width:${SHAPE.width}px;height:${SHAPE.height}px`]))
  })
})

describe("Palette miniatures", () => {
  const shape = (type: string) => shapeWrapper(row(type)).inner

  it("draws a finer line, and an End's at twice the weight", () => {
    expect(STROKE).toBe(1.3)
    expect(strokeOf("trigger")).toBe(1.3)
    expect(strokeOf("end")).toBe(2.6)
    expect(shape("trigger")).toContain('stroke-width="1.3"')
    expect(shape("end")).toContain('stroke-width="2.6"')
    expect(shape("end")).not.toContain('stroke-width="1.3"')
  })

  it("rounds an agent's, a script's and a subflow's corners to the miniature's scale", () => {
    expect(MINI_CORNER).toEqual({ agent: 10, script: 2, subflow: 4 })
    expect(shape("agent")).toContain("A 10 10 ")
    expect(shape("script")).toContain("A 2 2 ")
    expect(shape("subflow")).toContain("A 4 4 ")
  })

  it.each(NODE_TYPES)("dashes no %s", type => expect(shape(type)).not.toContain("stroke-dasharray"))
})

describe("Palette's decision entry", () => {
  it("is the only one for every kind of decision, a switch included", () => {
    expect(markup.match(/aria-label="Add \w+ node"/g)).toHaveLength(NODE_TYPES.length)
    expect(markup).not.toContain('aria-label="Add switch node"')
    expect(row("decision")).toContain("switch or judge")
  })
})

describe("Palette's End entry", () => {
  it("adds an End, which closes a branch", () => {
    expect(NODE_TYPES).toContain("end")
    expect(row("end")).toContain("Closes a branch")
  })
})

describe("the Palette's note", () => {
  it("offers a Note row under Notes, with a folded card glyph", () => {
    expect(markup).toContain('aria-label="Add note"')
    expect(markup).toContain(">Notes<")
  })
})
