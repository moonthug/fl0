import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { ReactFlowProvider } from "@xyflow/react"
import type { NodeProps } from "@xyflow/react"
import { NODE_TYPES, PORTS, type FlowNode, type NodeType } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { draftNode } from "../lib/draft.ts"
import type { StepNode } from "../lib/toFlow.ts"
import { NodeCard } from "./NodeCard.tsx"
import { SHAPES } from "./shapes.ts"

type HandleTag = { id: string; type: string; tag: string }

function handles(type: NodeType): HandleTag[] {
  const props = { id: type, data: { node: draftNode(type), invalid: false }, selected: false } as unknown as NodeProps<StepNode>
  const html = renderToStaticMarkup(<ReactFlowProvider><NodeCard {...props} /></ReactFlowProvider>)
  return [...html.matchAll(/<div[^>]*data-handleid="([^"]*)"[^>]*>/g)].map(m => ({
    id: m[1]!,
    type: /\bsource\b/.test(m[0]) ? "source" : "target",
    tag: m[0],
  }))
}

const sources = (type: NodeType) => handles(type).filter(h => h.type === "source" && !h.id.startsWith("loop")).map(h => h.id)

describe("NodeCard handles", () => {
  it("draws a gate's pass and fail", () => expect(sources("gate")).toEqual(["pass", "fail"]))
  it("draws a decision's yes and no, the no at the bottom and the top", () => expect(sources("decision")).toEqual(["yes", "no", "no-top"]))
  it("draws a human's answered and timeout", () => expect(sources("human")).toEqual(["answered", "timeout"]))
  it("draws an agent's one out", () => expect(sources("agent")).toEqual(["out"]))

  it("draws an in handle on every node but a trigger", () => {
    for (const type of NODE_TYPES) expect(handles(type).some(h => h.id === "in" && h.type === "target")).toBe(type !== "trigger")
  })

  it("keeps the loop handles", () => {
    expect(handles("agent").map(h => h.id)).toEqual(expect.arrayContaining(["loop-out", "loop-in"]))
  })

  it("classes and labels each port's handle by its kind and label, with no title to show it twice", () => {
    for (const type of NODE_TYPES) {
      for (const port of PORTS[type]) {
        const tag = handles(type).find(h => h.id === port.id)!.tag
        expect(tag).toContain(`handle-${port.kind}`)
        expect(tag).not.toContain("title=")
      }
    }
  })
})

describe("a handle's label", () => {
  // Read from disk: vitest hands a CSS import back empty.
  const css = readFileSync(new URL("../app.css", import.meta.url), "utf8")
  // The declarations of the first rule whose selector is exactly `selector`.
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`)
    return at < 0 ? "" : css.slice(at, css.indexOf("}", at))
  }

  it("rides on each port's handle", () => {
    const tag = renderToStaticMarkup(<ReactFlowProvider><NodeCard {...({ id: "g", data: { node: draftNode("gate"), invalid: false }, selected: false } as unknown as NodeProps<StepNode>)} /></ReactFlowProvider>)
    expect(tag).toContain('<span class="handle-label">fail</span>')
  })

  it("is left off a node's only port", () => {
    for (const type of NODE_TYPES) {
      const html = renderToStaticMarkup(<ReactFlowProvider><NodeCard {...({ id: type, data: { node: draftNode(type), invalid: false }, selected: false } as unknown as NodeProps<StepNode>)} /></ReactFlowProvider>)
      expect(html.includes("handle-label")).toBe(PORTS[type].length > 1)
    }
  })

  it("always shows, with no hover needed", () => {
    expect(rule(".react-flow__handle .handle-label")).not.toMatch(/opacity:\s*0;/)
    expect(css).not.toContain(".react-flow__handle:hover .handle-label")
  })

  it("leaves a loop handle and the no port's spare side undrawn while no edge uses them", () => {
    expect(rule(".react-flow__handle.handle-unseen")).toMatch(/opacity:\s*0;/)
    for (const type of NODE_TYPES) {
      for (const h of handles(type)) expect(h.tag.includes("handle-unseen")).toBe(h.id.startsWith("loop-") || h.id === "no-top")
    }
  })

  it("sits inside the node: left of a right handle, under a top one, over a bottom one", () => {
    expect(rule(".react-flow__handle-right .handle-label")).toMatch(/right:\s*calc\(100% \+ 3px\)/)
    expect(rule(".react-flow__handle-top .handle-label")).toMatch(/top:\s*calc\(100% \+ 2px\)/)
    expect(rule(".react-flow__handle-bottom .handle-label")).toMatch(/bottom:\s*calc\(100% \+ 2px\)/)
  })
})

describe("an input handle", () => {
  it("is drawn on every node that has one", () => {
    for (const type of NODE_TYPES) {
      const input = handles(type).find(h => h.id === "in")
      if (input) expect(input.tag).toContain("handle-in")
    }
  })
})

describe("an End", () => {
  const card = (node: FlowNode) =>
    renderToStaticMarkup(<ReactFlowProvider><NodeCard {...({ id: node.id, data: { node, invalid: false }, selected: false } as unknown as NodeProps<StepNode>)} /></ReactFlowProvider>)
  const paths = (html: string) => [...html.matchAll(/<path d="([^"]*)" class="([^"]*)"/g)].map(m => ({ d: m[1]!, cls: m[2]! }))

  it("is drawn as a terminator, the trigger's shape, in its own colour", () => {
    const [shape] = paths(card(draftNode("end")))
    expect(SHAPES.end).toEqual(SHAPES.trigger)
    expect(shape!.d).toMatch(/^M [\d.]+ [\d.]+ H [\d.]+ A /)
    expect(shape!.cls).toContain("stroke-node-end")
  })

  it("is drawn in the error colour when its outcome is failed", () => {
    const [shape] = paths(card({ ...draftNode("end"), outcome: "failed" } as FlowNode))
    expect(shape!.cls).toContain("stroke-error")
    expect(shape!.cls).toContain("fill-error/15")
  })

  it("wraps its reason between words, as it is prose", () => {
    const html = card({ ...draftNode("end"), outcome: "failed", reason: "Gave up after three questions were left unanswered" } as FlowNode)
    const sub = html.match(/<span class="([^"]*)">failed: Gave up/)
    expect(sub?.[1]).toContain("break-words")
    expect(sub?.[1]).not.toContain("break-all")
  })

  it("has an in handle and no way out, not even a loop", () => {
    expect(handles("end").filter(h => h.type === "source")).toEqual([])
    expect(handles("end").some(h => h.id === "in")).toBe(true)
  })
})

describe("a node in a live Run", () => {
  const card = (run?: unknown) => {
    const props = { id: "a", data: { node: draftNode("agent"), invalid: false, run }, selected: false } as unknown as NodeProps<StepNode>
    return renderToStaticMarkup(<ReactFlowProvider><NodeCard {...props} /></ReactFlowProvider>)
  }

  it("shows a badge for each status, with a failure's reason in its title", () => {
    expect(card({ status: { kind: "running" }, passes: 1 })).toMatch(/badge badge-sm badge-info[^>]*>.*running/)
    expect(card({ status: { kind: "finished" }, passes: 1 })).toMatch(/badge badge-sm badge-success[^>]*>.*finished/)
    expect(card({ status: { kind: "waiting", until: "2026-12-18T00:00:00.000Z" }, passes: 1 })).toMatch(/badge badge-sm badge-warning[^>]*>.*waiting/)
    expect(card({ status: { kind: "failed", reason: "tests red" }, passes: 1 })).toMatch(/badge badge-sm badge-error[^>]*title="tests red"[^>]*>.*failed/)
    expect(card({ status: { kind: "timed-out", reason: "no answer" }, passes: 1 })).toMatch(/badge badge-sm badge-neutral[^>]*title="no answer"[^>]*>.*timed out/)
  })

  it("counts passes only once a loop sends the Run back", () => {
    expect(card({ status: { kind: "finished" }, passes: 1 })).not.toContain("×")
    expect(card({ status: { kind: "running" }, passes: 3 })).toContain("×3")
  })

  it("shows no badge outside a Run", () => expect(card()).not.toContain("badge-sm"))
})
