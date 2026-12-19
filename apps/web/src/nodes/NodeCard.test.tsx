import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { ReactFlowProvider } from "@xyflow/react"
import type { NodeProps } from "@xyflow/react"
import { NODE_TYPES, PORTS, type FlowNode, type NodeType } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { draftNode } from "../lib/draft.ts"
import type { StepNode } from "../lib/toFlow.ts"
import { NodeCard } from "./NodeCard.tsx"
import { face, SHAPES, SIZE } from "./shapes.ts"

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

  it("sits outside the shape: 9px right of a right handle and 7px up, 8px right of a bottom one and 15px down, 8px right of a top one and 8px up", () => {
    const right = rule(".react-flow__handle-right .handle-label")
    expect(right).toMatch(/left:\s*calc\(50% \+ 9px\)/)
    expect(right).toMatch(/bottom:\s*calc\(50% \+ 7px - var\(--label-descent\)\)/)
    expect(right).not.toMatch(/(^|[^-])right:/)
    const bottom = rule(".react-flow__handle-bottom .handle-label")
    expect(bottom).toMatch(/left:\s*calc\(50% \+ 8px\)/)
    expect(bottom).toMatch(/bottom:\s*calc\(50% - 15px - var\(--label-descent\)\)/)
    const top = rule(".react-flow__handle-top .handle-label")
    expect(top).toMatch(/left:\s*calc\(50% \+ 8px\)/)
    expect(top).toMatch(/bottom:\s*calc\(50% \+ 8px - var\(--label-descent\)\)/)
  })

  it("is 11px sans at weight 500 in a light grey, with no background", () => {
    const label = rule(".react-flow__handle .handle-label")
    expect(label).toMatch(/font-size:\s*11px;/)
    expect(label).toMatch(/line-height:\s*11px;/)
    expect(label).toMatch(/font-weight:\s*500;/)
    expect(label).toMatch(/color:\s*#c9c9d2;/)
    expect(label).not.toContain("mono")
    expect(label).not.toContain("background")
  })

  it("moves clear of the limit chip on an edge it starts: up off a right handle, past the chip beside a top or bottom one", () => {
    expect(rule(".react-flow__handle-right.handle-limited .handle-label")).toMatch(/bottom:\s*calc\(50% \+ 12px - var\(--label-descent\)\)/)
    expect(rule(".react-flow__handle-bottom.handle-limited .handle-label")).toMatch(/left:\s*calc\(50% \+ 27px\)/)
    expect(rule(".react-flow__handle-top.handle-limited .handle-label")).toMatch(/left:\s*calc\(50% \+ 27px\)/)
    const props = { id: "g", data: { node: draftNode("gate"), invalid: false, limited: ["fail"] }, selected: false } as unknown as NodeProps<StepNode>
    const html = renderToStaticMarkup(<ReactFlowProvider><NodeCard {...props} /></ReactFlowProvider>)
    expect(html).toMatch(/data-handleid="fail"[^>]*handle-limited|handle-limited[^>]*data-handleid="fail"/)
    expect(html.match(/handle-limited/g)).toHaveLength(1)
  })

  it("keeps no room for names inside the shape", () => {
    expect(css).not.toContain("handle-on-point")
    for (const type of NODE_TYPES) for (const h of handles(type)) expect(h.tag).not.toContain("handle-on-point")
  })

  it("draws a port no edge uses hollow, with its name dimmed", () => {
    for (const type of NODE_TYPES) {
      for (const port of PORTS[type]) expect(handles(type).find(h => h.id === port.id)!.tag).toContain("handle-unused")
    }
    expect(rule(".react-flow__handle.handle-unused")).toMatch(/background:\s*var\(--color-base-100\)/)
    expect(rule(".react-flow__handle.handle-unused .handle-label")).toMatch(/color:\s*#9a9aa6;/)
  })
})

describe("a handle's size", () => {
  const css = readFileSync(new URL("../app.css", import.meta.url), "utf8")
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`)
    return at < 0 ? "" : css.slice(at, css.indexOf("}", at))
  }

  it("is 8px for a way out and 7px for a way in", () => {
    for (const kind of ["out", "branch", "timeout"]) expect(rule(`.react-flow__handle.handle-${kind}`)).toMatch(/width:\s*8px;[\s\S]*height:\s*8px;/)
    expect(rule(".react-flow__handle.handle-in")).toMatch(/width:\s*7px;[\s\S]*height:\s*7px;/)
  })

  it("takes a grab from 10px off its centre in any direction, diagonals too, without looking bigger", () => {
    const hit = rule(".react-flow__handle::before")
    expect(hit).toMatch(/content:\s*"";/)
    // A square 1px past 10px on each side: a 20px box misses a press exactly 10px right or below, and a circle misses diagonals.
    expect(hit).toMatch(/width:\s*22px;/)
    expect(hit).toMatch(/height:\s*22px;/)
    expect(hit).not.toContain("border-radius")
    expect(hit).toMatch(/translate\(-50%, -50%\)/)
    expect(hit).toMatch(/background:\s*transparent;/)
    expect(hit).not.toContain("pointer-events: none")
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

const paths = (html: string) => [...html.matchAll(/<path d="([^"]*)" class="([^"]*)"[^>]*>/g)].map(m => ({ d: m[1]!, cls: m[2]!, tag: m[0] }))
// The path that carries the type's tint and line, over the body.
const line = (html: string) => paths(html).find(p => /\bstroke-/.test(p.cls) && /\bfill-(?!none)/.test(p.cls))!

describe("a Node's drawing", () => {
  const card = (type: NodeType, props: { selected?: boolean; invalid?: boolean } = {}) => {
    const node = type === "agent" ? { ...draftNode(type), skills: ["tdd"] } : draftNode(type)
    const all = { id: type, data: { node, invalid: props.invalid ?? false }, selected: props.selected ?? false } as unknown as NodeProps<StepNode>
    return renderToStaticMarkup(<ReactFlowProvider><NodeCard {...all} /></ReactFlowProvider>)
  }

  it.each(NODE_TYPES)("draws a %s as a lifted body under a 6% tint and an 85% line of its hue", type => {
    const [body, shape] = paths(card(type))
    expect(body!.cls).toBe("fill-[#1a1a1f]")
    expect(body!.tag).toContain("drop-shadow(0 3px 5px rgb(0 0 0 / .55))")
    expect(shape!.d).toBe(body!.d)
    expect(shape!.cls).toBe(`fill-node-${type}/6 stroke-node-${type}/85`)
    expect(shape!.tag).toContain('stroke-linejoin="round"')
    expect(shape!.tag).toContain(`stroke-width="${type === "end" ? 3 : 1.5}"`)
  })

  it.each(NODE_TYPES)("dashes no %s", type => expect(card(type, { invalid: true })).not.toContain("stroke-dasharray"))

  it("rounds an agent's corners more than a script's, and a subflow's between", () => {
    expect(line(card("agent")).d).toContain("A 14 14 ")
    expect(line(card("script")).d).toContain("A 3 3 ")
    expect(line(card("subflow")).d).toContain("A 5 5 ")
  })

  it("draws an invalid Node's line solid in the failure colour, over its own tint", () => {
    expect(line(card("human", { invalid: true })).cls).toBe("fill-node-human/6 stroke-[#ff6b4e]")
  })

  it("rings a selected Node in white along its shape, 3px clear of its line", () => {
    const [ring, gap, body, shape] = paths(card("agent", { selected: true }))
    expect(ring!.cls).toBe("fill-none stroke-[color:var(--select-ring)]")
    expect(ring!.tag).toContain('stroke-width="12"')
    expect(gap!.cls).toBe("fill-none stroke-base-100")
    expect(gap!.tag).toContain('stroke-width="7.5"')
    expect(new Set([ring!.d, gap!.d, body!.d, shape!.d]).size).toBe(1)
    expect(card("agent")).not.toContain("--select-ring")
  })

  it("keeps a selected End's ring 3px clear of its heavier line", () => {
    const [ring, gap] = paths(card("end", { selected: true }))
    expect(ring!.tag).toContain('stroke-width="13.5"')
    expect(gap!.tag).toContain('stroke-width="9"')
  })

  it("draws an agent's skills as quiet chips, not in the theme's primary", () => {
    const html = card("agent")
    expect(html).toContain('<span class="inline-flex h-[14px] items-center rounded-[4px] bg-[#2a2a32] px-1 text-[10px] text-[#cfd2ff]">tdd</span>')
    expect(html).not.toContain("primary")
  })
})

describe("the canvas's colours", () => {
  const css = readFileSync(new URL("../app.css", import.meta.url), "utf8")
  const canvas = css.slice(css.indexOf(".react-flow {"))
  const rule = (selector: string) => canvas.slice(canvas.indexOf(`${selector} {`), canvas.indexOf("}", canvas.indexOf(`${selector} {`)))

  it("names each colour's one job as a token on the canvas", () => {
    const tokens = { "select-ring": "#ececf1", "state-run": "#ececf1", "state-ok": "#7be0a6", "state-fail": "#ff6b4e", "state-wait": "#f7e463", edge: "#5a5a64", "edge-taken": "#c3c7ff", "node-fill": "#1a1a1f", "node-line": "#7a7a85" }
    for (const [name, value] of Object.entries(tokens)) expect(rule(".react-flow")).toContain(`--${name}: ${value};`)
  })

  it("keeps the theme's primary, the agent's indigo, off the canvas", () => {
    expect(canvas).not.toMatch(/primary|#8592ff|--color-(error|warning|info)/)
  })

  it("draws handles in the select ring and the neutral line", () => {
    expect(rule(".react-flow__handle.handle-out")).toContain("background: var(--select-ring)")
    expect(rule(".react-flow__handle.handle-branch")).toContain("border: 1.6px solid var(--select-ring)")
    expect(rule(".react-flow__handle.handle-in")).toContain("border: 1.5px solid var(--node-line)")
    expect(rule(".react-flow__handle.handle-timeout")).toContain("background: var(--state-wait)")
  })

  it("dashes only the failure and timeout Edges", () => {
    const dashed = [...canvas.matchAll(/([^{}]+)\{[^}]*stroke-dasharray: (?!none)[^}]*\}/g)].map(m => m[1]!.replace(/\/\*[\s\S]*?\*\//g, "").trim())
    expect(dashed).toEqual([".react-flow__edge.edge-failure .react-flow__edge-path", ".react-flow__edge.edge-timeout .react-flow__edge-path"])
    expect(rule(".react-flow__edge.edge-failure .react-flow__edge-path")).toContain("stroke: var(--state-fail)")
    expect(rule(".react-flow__edge.edge-timeout .react-flow__edge-path")).toContain("stroke: var(--state-wait)")
  })

  it("draws a taken Edge in its own colour and a selected one in the select ring, 3px, without a glow", () => {
    expect(rule(".react-flow__edge.edge-taken .react-flow__edge-path")).toContain("stroke: var(--edge-taken)")
    expect(rule(".react-flow__edge.edge-taken .react-flow__edge-path")).toContain("stroke-width: 2;")
    // Solid even on a failure or timeout Edge the Run took.
    expect(rule(".react-flow__edge.edge-taken .react-flow__edge-path")).toContain("stroke-dasharray: none;")
    expect(rule(".react-flow")).toContain("--xy-edge-stroke-width: 1.5;")
    expect(rule(".react-flow")).toContain("--xy-edge-stroke: var(--edge);")
    expect(rule(".react-flow")).toContain("--xy-edge-stroke-selected: var(--select-ring);")
    const selected = rule(".react-flow__edge.selected .react-flow__edge-path")
    expect(selected).toContain("stroke-width: 3;")
    expect(selected).not.toContain("filter")
    expect(rule(".react-flow__edge.selected .react-flow__edge-text")).toContain("fill: var(--select-ring)")
  })
})

describe("an End", () => {
  const card = (node: FlowNode) =>
    renderToStaticMarkup(<ReactFlowProvider><NodeCard {...({ id: node.id, data: { node, invalid: false }, selected: false } as unknown as NodeProps<StepNode>)} /></ReactFlowProvider>)

  it("is drawn as a terminator, the trigger's shape, in its own colour", () => {
    const shape = line(card(draftNode("end")))
    expect(SHAPES.end).toEqual(SHAPES.trigger)
    expect(shape.d).toMatch(/^M [\d.]+ [\d.]+ H [\d.]+ A /)
    expect(shape.cls).toContain("stroke-node-end/85")
    expect(shape.cls).toContain("fill-node-end/6")
  })

  it("has a line twice a trigger's, so the two pills differ without colour", () => {
    expect(line(card(draftNode("end"))).tag).toContain('stroke-width="3"')
    expect(line(card(draftNode("trigger"))).tag).toContain('stroke-width="1.5"')
  })

  it("is drawn in the failure colour when its outcome is failed", () => {
    const shape = line(card({ ...draftNode("end"), outcome: "failed" } as FlowNode))
    expect(shape.cls).toContain("stroke-[#ff6b4e]")
    expect(shape.cls).toContain("fill-[#ff6b4e]/13")
    expect(shape.tag).toContain('stroke-width="3"')
  })

  it("shows its reason alone on one clamped line, without the outcome its chip already shows", () => {
    const html = card({ ...draftNode("end"), outcome: "failed", reason: "Gave up after three questions were left unanswered" } as FlowNode)
    const sub = html.match(/<span class="([^"]*)">Gave up after three questions were left unanswered<\/span>/)
    expect(sub?.[1]).toBe("truncate font-mono text-[10.5px] leading-[14px] text-[#9a9aa6]")
    expect(html).not.toContain("failed:")
    expect(html).toContain("bg-[#ff6b4e]")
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
    expect(card({ status: { kind: "running" }, passes: 1 })).toMatch(/badge badge-sm badge-neutral[^>]*>.*running/)
    expect(card({ status: { kind: "finished" }, passes: 1 })).toMatch(/badge badge-sm badge-success[^>]*>.*finished/)
    expect(card({ status: { kind: "waiting", until: "2026-12-18T00:00:00.000Z" }, passes: 1 })).toMatch(/badge badge-sm badge-warning[^>]*>.*waiting/)
    expect(card({ status: { kind: "failed", reason: "tests red" }, passes: 1 })).toMatch(/badge badge-sm badge-error[^>]*title="tests red"[^>]*>.*failed/)
    expect(card({ status: { kind: "timed-out", reason: "no answer" }, passes: 1 })).toMatch(/badge badge-sm badge-neutral[^>]*title="no answer"[^>]*>.*timed out/)
  })

  it("shows a Node the Run ended on as stopped, without a spinner, and keeps its passes", () => {
    const html = card({ status: { kind: "stopped" }, passes: 2 })
    expect(html).toMatch(/badge badge-sm badge-neutral[^>]*>.*stopped/)
    expect(html).not.toContain("loading-spinner")
    expect(html).toContain("×2")
  })

  it("counts passes only once a loop sends the Run back", () => {
    expect(card({ status: { kind: "finished" }, passes: 1 })).not.toContain("×")
    expect(card({ status: { kind: "running" }, passes: 3 })).toContain("×3")
  })

  it("shows no badge outside a Run", () => expect(card()).not.toContain("badge-sm"))

  it("lays the badge over the shape's top-right corner, outside the text, so the Node keeps its size", () => {
    const html = card({ status: { kind: "running" }, passes: 1 })
    expect(html).toMatch(/<span class="absolute top-0 right-0 z-10 -translate-y-1\/2"><span class="badge badge-sm/)
    const text = html.slice(html.indexOf('data-testid="node-text"'), html.indexOf("</h3>"))
    expect(text).not.toContain("badge-sm")
    expect(html.match(/^<div class="relative" style="([^"]*)"/)?.[1]).toBe("width:188px;height:60px")
    expect(card().match(/^<div class="relative" style="([^"]*)"/)?.[1]).toBe("width:188px;height:60px")
  })
})

describe("a Node's face", () => {
  const LONG = "Read the ticket and decide whether it is ready to be built"
  const card = (node: FlowNode, run?: unknown) =>
    renderToStaticMarkup(<ReactFlowProvider><NodeCard {...({ id: node.id, data: { node, invalid: false, run }, selected: false } as unknown as NodeProps<StepNode>)} /></ReactFlowProvider>)
  const size = (html: string) => html.match(/^<div class="relative" style="([^"]*)"/)?.[1]
  // The base content colour is #ececf1; a style prop of the element with this test id.
  const px = (html: string, testid: string, prop: string) => {
    const tag = html.match(new RegExp(`<[^>]*data-testid="${testid}"[^>]*>`))?.[0] ?? ""
    return Number(tag.match(new RegExp(`[";]${prop}:([\\d.]+)px`))?.[1])
  }

  it.each(NODE_TYPES)("draws a %s at its shape's size, whatever its label and whether or not a Run is live", type => {
    const { width, height } = SIZE[SHAPES[type].kind]
    const node = draftNode(type)
    expect(LONG.length).toBeGreaterThanOrEqual(58)
    for (const html of [card(node), card({ ...node, label: `${LONG}!!` }), card(node, { status: { kind: "running" }, passes: 2 })]) {
      expect(size(html)).toBe(`width:${width}px;height:${height}px`)
      expect(html).not.toContain("badge-sm\"></span><h3")
    }
  })

  it.each(NODE_TYPES.filter(t => t !== "decision"))("puts a %s's name 36px right of its chip's left edge, clamped to two lines, with the whole label on hover", type => {
    const html = card({ ...draftNode(type), label: LONG })
    expect(px(html, "node-text", "left") - px(html, "node-chip", "left")).toBe(36)
    expect(px(html, "node-chip", "width")).toBe(26)
    expect(html).toContain(`<h3 title="${LONG}" class="line-clamp-2 text-[13px] leading-[15px] font-semibold break-words text-base-content">${LONG}</h3>`)
  })

  it("names every type in the same place from its chip, and places chip and text where face() says", () => {
    for (const type of NODE_TYPES) {
      const html = card(draftNode(type))
      const { chip, text } = face(SHAPES[type].kind)
      expect([px(html, "node-chip", "left"), px(html, "node-chip", "top")], type).toEqual([chip.left, chip.top])
      expect([px(html, "node-text", "left"), px(html, "node-text", "top"), px(html, "node-text", "width")], type).toEqual([text.left, text.top, text.width])
    }
  })

  it.each(["script", "gate", "store", "human", "subflow"] as const)("shows a %s's type word in its hue as its detail line", type => {
    expect(card(draftNode(type))).toContain(`<span class="text-[11px] leading-[14px] font-medium text-node-${type}">${type}</span>`)
  })

  it("follows an agent's type word with its skills, on one line that never wraps", () => {
    const html = card({ ...draftNode("agent"), skills: ["tdd", "review"] } as FlowNode)
    expect(html).toMatch(/<div class="flex items-center gap-1 overflow-hidden whitespace-nowrap"><span class="[^"]*text-node-agent">agent<\/span><span class="inline-flex h-\[14px\][^>]*>tdd<\/span><span[^>]*>review<\/span><\/div>/)
  })

  it("shows a trigger's event instead of its type word", () => {
    const html = card({ ...draftNode("trigger"), source: "adapter", adapter: "tracker", event: "issue.ready", config: {} } as FlowNode)
    expect(html).toContain('<span class="truncate font-mono text-[10.5px] leading-[14px] text-[#9a9aa6]">issue.ready</span>')
    expect(html).not.toContain(">trigger</span>")
  })

  it("centres a decision's smaller chip and its one-line name, with no detail line", () => {
    const html = card({ ...draftNode("decision"), label: LONG })
    expect(px(html, "node-chip", "width")).toBe(24)
    expect(html).toContain(`<h3 title="${LONG}" class="truncate text-center text-[13px] leading-[16px] font-semibold text-base-content">${LONG}</h3>`)
    expect(html).not.toContain(">decision</span>")
    expect(html).not.toContain("line-clamp-2")
  })
})

describe("a port's name and the Node's text", () => {
  const css = readFileSync(new URL("../app.css", import.meta.url), "utf8")
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`)
    return at < 0 ? "" : css.slice(at, css.indexOf("}", at))
  }

  it("puts a human's timeout at three quarters of its width, past the name", () => {
    expect(handles("human").find(h => h.id === "timeout")!.tag).toContain("left:75%")
  })

})
