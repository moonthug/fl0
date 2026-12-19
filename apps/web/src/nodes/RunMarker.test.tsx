import { readdirSync, readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { ReactFlowProvider } from "@xyflow/react"
import type { NodeProps } from "@xyflow/react"
import { describe, expect, it } from "vitest"
import type { RunNode } from "../lib/toFlow.ts"
import { RunMarker } from "./RunMarker.tsx"

describe("the Run marker", () => {
  const html = renderToStaticMarkup(<ReactFlowProvider><RunMarker {...({ id: "run", data: {} } as unknown as NodeProps<RunNode>)} /></ReactFlowProvider>)
  const box = html.match(/<div class="([^"]*)" title="Run stopped/)?.[1] ?? ""

  it("has a solid border, as only the failure and timeout Edges are dashed", () => {
    expect(box).toContain("border-solid")
    expect(html).not.toMatch(/dashed|dasharray/)
  })

  it("is a small pill on the canvas colour: a 1px line and 11px text", () => {
    expect(box.split(" ")).toEqual(expect.arrayContaining(["rounded-full", "border", "bg-base-100", "text-[11px]"]))
    expect(box).not.toMatch(/border-2|rounded-box|text-xs/)
  })

  it("is drawn in the failure colour's token, not the theme's error", () => {
    expect(box).toContain("border-[color:var(--state-fail)]")
    expect(box).toContain("text-[color:var(--state-fail)]")
    expect(box).not.toMatch(/\berror\b/)
  })
})

describe("what is drawn on the canvas", () => {
  // Every Node and Edge component; app.css's own dashes are checked in NodeCard.test.tsx.
  const sources = ["../nodes", "../edges"].flatMap(dir =>
    readdirSync(new URL(dir, import.meta.url))
      .filter(name => /\.tsx?$/.test(name) && !/\.test\./.test(name))
      .map(name => ({ name, text: readFileSync(new URL(`${dir}/${name}`, import.meta.url), "utf8") })),
  )

  it("covers the Node and Edge components", () => {
    expect(sources.map(s => s.name)).toEqual(expect.arrayContaining(["RunMarker.tsx", "NodeShape.tsx", "NodeCard.tsx", "BendEdge.tsx"]))
  })

  it.each(sources)("$name dashes nothing but a running Node's march and spinner", ({ text }) => {
    const still = text.split("\n").filter(l => !/run-(march|spin)/.test(l)).join("\n")
    expect(still).not.toMatch(/border-dashed|outline-dashed|strokeDasharray|stroke-dasharray|\banimated\b/)
  })

  it.each(sources)("$name reads the select ring from its token, so it changes with a selected Edge", ({ text }) => {
    expect(text).not.toMatch(/#ececf1/i)
  })

  it("draws a selected Edge's bend handles in the select ring", () => {
    const bend = sources.find(s => s.name === "BendEdge.tsx")!.text
    expect(bend).toContain("border-[color:var(--select-ring)] bg-base-100 hover:bg-[color:var(--select-ring)]")
    expect(bend).toContain("border-base-100 bg-[color:var(--select-ring)]")
  })

  it.each(sources)("$name keeps the theme's primary, the agent's indigo, off the canvas", ({ text }) => {
    expect(text).not.toMatch(/\b(border|bg|text|fill|stroke|outline|badge)-primary\b|#8592ff/)
  })
})
