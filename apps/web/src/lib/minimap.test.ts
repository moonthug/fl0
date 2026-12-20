import { readFileSync } from "node:fs"
import { NODE_TYPES, type FlowNode } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { draftNode } from "./draft.ts"
import { runColor, typeColor, TYPE_HUE, UNTOUCHED } from "./minimap.ts"
import type { CanvasNode } from "./toFlow.ts"

const step = (node: FlowNode, extra: Record<string, unknown> = {}) => ({ id: node.id, type: "step", position: { x: 0, y: 0 }, data: { node, invalid: false, ...extra } }) as CanvasNode
const marker = { id: "run", type: "run", position: { x: 0, y: 0 }, data: {} } as CanvasNode
const css = readFileSync(new URL("../app.css", import.meta.url), "utf8")

describe("the editor's minimap", () => {
  it("draws each Node in its type's hue, the same as app.css's", () => {
    for (const type of NODE_TYPES) {
      const hue = css.match(new RegExp(`--color-node-${type}:\\s*(#[0-9a-f]{6});`))?.[1]
      expect(hue).toBeDefined()
      expect(TYPE_HUE[type]).toBe(hue)
      expect(typeColor(step(draftNode(type)))).toBe(hue)
    }
  })

  it("doesn't draw the run marker", () => expect(typeColor(marker)).toBe("transparent"))
})

describe("a Run's minimap", () => {
  const run = (kind: string, type: FlowNode["type"] = "agent", node?: Partial<FlowNode>) =>
    runColor(step({ ...draftNode(type), ...node } as FlowNode, { run: { status: { kind, reason: "r", until: "t" }, passes: 1 } }))

  it("colours each Node by its state", () => {
    expect(run("finished")).toBe("#7be0a6")
    expect(run("failed")).toBe("#ff6b4e")
    expect(run("running")).toBe("#ececf1")
    expect(run("waiting")).toBe("#f7e463")
    expect(run("timed-out")).toBe("#9a9aa6")
    expect(run("stopped")).toBe("#9a9aa6")
  })

  it("colours a finished End whose outcome failed as failed", () => {
    expect(run("finished", "end", { outcome: "failed" } as Partial<FlowNode>)).toBe("#ff6b4e")
  })

  it("greys a Node the Run never reached", () => {
    expect(UNTOUCHED).toBe("#3a3a42")
    expect(runColor(step(draftNode("agent")))).toBe("#3a3a42")
    expect(runColor(step(draftNode("agent"), { untouched: true }))).toBe("#3a3a42")
  })

  it("doesn't draw the run marker", () => expect(runColor(marker)).toBe("transparent"))
})
