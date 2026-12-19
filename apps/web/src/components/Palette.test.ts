import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { NODE_TYPES } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { bar, contains, lid, SHAPES } from "../nodes/shapes.ts"
import { ICON, iconBox, MINI_CORNER, Palette, SHAPE, STROKE, strokeOf } from "./Palette.tsx"

const markup = renderToStaticMarkup(createElement(Palette, { onAdd: () => {} }))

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

describe("Palette icon geometry", () => {
  // The icon's box grown by the stroke and 1px, so the icon clears each line's drawn edge.
  const grown = (type: (typeof NODE_TYPES)[number]) => {
    const margin = strokeOf(type) + 1
    const { left, top } = iconBox(SHAPES[type].kind)
    return { left: left - margin, top: top - margin, right: left + ICON + margin, bottom: top + ICON + margin }
  }

  it.each(NODE_TYPES)("%s icon sits clear inside its outline", type => {
    const { left, top, right, bottom } = grown(type)
    const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
    for (const corner of corners) expect(contains(SHAPES[type].kind, SHAPE, corner, MINI_CORNER[type]), JSON.stringify(corner)).toBe(true)
  })

  it.each(NODE_TYPES)("%s icon clears the shape's inner lines", type => {
    const { left, top, right } = grown(type)
    const kind = SHAPES[type].kind
    // The lid's near rim is lowest mid-width, at the top inset plus the lid's full depth.
    if (kind === "cylinder") expect(top).toBeGreaterThanOrEqual(strokeOf(type) / 2 + 2 * lid(SHAPE.height))
    if (kind === "predefined") {
      expect(left).toBeGreaterThanOrEqual(bar(SHAPE.width))
      expect(right).toBeLessThanOrEqual(SHAPE.width - bar(SHAPE.width))
    }
  })
})

describe("Palette rows", () => {
  it.each(NODE_TYPES)("%s draws its icon inside the shape, not beside the name", type => {
    const html = row(type)
    const { inner } = shapeWrapper(html)
    // The NodeShape svg and the icon svg, both inside the wrapper.
    expect(inner.match(/<svg/g)).toHaveLength(2)
    expect(inner).toContain(`width="${ICON}"`)
    const { left, top } = iconBox(SHAPES[type].kind)
    expect(inner).toContain(`style="left:${left}px;top:${top}px"`)
    expect(html.match(/<svg/g)).toHaveLength(2)

    const name = html.match(/<span class="[^"]*font-semibold[^"]*">([\s\S]*?)<\/span>/)
    expect(name?.[1]).toBe(type)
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

describe("Palette's End entry", () => {
  it("adds an End, which closes a branch", () => {
    expect(NODE_TYPES).toContain("end")
    expect(row("end")).toContain("Closes a branch")
  })
})
