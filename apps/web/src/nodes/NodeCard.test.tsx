import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { ReactFlowProvider } from "@xyflow/react"
import type { NodeProps } from "@xyflow/react"
import { NODE_TYPES, PORTS, type FlowNode, type NodeType } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { draftNode, emptyFlow } from "../lib/draft.ts"
import { outputsCard, OUTPUTS_ID, type OutputsNode, type StepNode } from "../lib/toFlow.ts"
import { OutputsCard } from "./OutputsCard.tsx"
import { NodeCard } from "./NodeCard.tsx"
import { typeName } from "./typeName.ts"
import { face, nodeSize, SHAPES, TIMEOUT_AT } from "./shapes.ts"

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

  it("has a loop handle to leave by, but one way in, so loops enter where every edge does", () => {
    expect(handles("agent").map(h => h.id)).toContain("loop-out")
    for (const type of NODE_TYPES) expect(handles(type).filter(h => h.type === "target").map(h => h.id)).toEqual(type === "trigger" ? [] : ["in"])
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

// The far-zoom hooks (node-line, node-ring, node-ring-gap) are left out: they draw nothing themselves.
const paths = (html: string) => [...html.matchAll(/<path d="([^"]*)" class="([^"]*)"[^>]*>/g)].map(m => ({ d: m[1]!, cls: m[2]!.replace(/^node-[a-z-]+ /, ""), tag: m[0] }))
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
    const tokens = { "select-ring": "#ececf1", edge: "#5a5a64", "edge-taken": "#c3c7ff", "node-fill": "#1a1a1f", "node-line": "#7a7a85" }
    for (const [name, value] of Object.entries(tokens)) expect(rule(".react-flow")).toContain(`--${name}: ${value};`)
    // The state colours are the whole page's, as the Runs page's Timeline draws the same states off the canvas.
    const states = { "state-run": "#ececf1", "state-ok": "#7be0a6", "state-fail": "#ff6b4e", "state-wait": "#f7e463" }
    for (const [name, value] of Object.entries(states)) expect(css).toMatch(new RegExp(`:root \\{[^}]*--${name}: ${value};`))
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

  it("draws a taken Edge in its own colour and a selected one in the select ring, 3.5px, without a glow", () => {
    expect(rule(".react-flow__edge.edge-taken .react-flow__edge-path")).toContain("stroke: var(--edge-taken)")
    expect(rule(".react-flow__edge.edge-taken .react-flow__edge-path")).toContain("stroke-width: 3;")
    // Solid even on a failure or timeout Edge the Run took.
    expect(rule(".react-flow__edge.edge-taken .react-flow__edge-path")).toContain("stroke-dasharray: none;")
    expect(rule(".react-flow")).toContain("--xy-edge-stroke-width: 2.5;")
    expect(rule(".react-flow")).toContain("--xy-edge-stroke: var(--edge);")
    expect(rule(".react-flow")).toContain("--xy-edge-stroke-selected: var(--select-ring);")
    const selected = rule(".react-flow__edge.selected .react-flow__edge-path")
    expect(selected).toContain("stroke-width: 3.5;")
    expect(selected).not.toContain("filter")
    expect(rule(".react-flow__edge.selected .react-flow__edge-text")).toContain("fill: var(--select-ring)")
  })
})

describe("a Run's motion and dimming", () => {
  const css = readFileSync(new URL("../app.css", import.meta.url), "utf8")
  const block = (start: string) => {
    const at = css.indexOf(start)
    return at < 0 ? "" : css.slice(at, css.indexOf("}", at))
  }
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"))

  it("marches a running line 22px a second and turns the spinner once a second, for ever", () => {
    expect(block("@keyframes run-march")).toContain("stroke-dashoffset: -22")
    expect(block(".run-march {")).toContain("animation: run-march 1s linear infinite")
    expect(block("@keyframes run-spin")).toContain("rotate(360deg)")
    expect(block(".run-spin {")).toContain("animation: run-spin 1s linear infinite")
  })

  it("stills both under reduced motion: a solid line and a still three-quarter arc", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)")
    expect(reduced.slice(reduced.indexOf(".run-march {"), reduced.indexOf("}", reduced.indexOf(".run-march {")))).toMatch(/animation: none;[\s\S]*stroke-dasharray: none/)
    expect(reduced.slice(reduced.indexOf(".run-spin {"), reduced.indexOf("}", reduced.indexOf(".run-spin {")))).toContain("animation: none")
  })

  it("draws the Nodes and Edges a Run never reached at 40%", () => {
    expect(block(".react-flow__node.run-untouched,")).toContain(".react-flow__edge.run-untouched {")
    expect(block(".react-flow__node.run-untouched,")).toContain("opacity: 0.4")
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
  const card = (run?: unknown, type: NodeType = "agent") => {
    const props = { id: "a", data: { node: draftNode(type), invalid: false, run }, selected: false } as unknown as NodeProps<StepNode>
    return renderToStaticMarkup(<ReactFlowProvider><NodeCard {...props} /></ReactFlowProvider>)
  }
  const pips = (html: string) => [...html.matchAll(/<span[^>]*data-testid="run-pip"[^>]*>(.*?)<\/span>/g)]
  const pip = (html: string) => {
    const all = pips(html)
    expect(all).toHaveLength(1)
    const [tag, inner] = [all[0]![0].slice(0, all[0]![0].indexOf(">") + 1), all[0]![1]!]
    return { tag, inner, status: tag.match(/data-status="([^"]*)"/)?.[1], title: tag.match(/ title="([^"]*)"/)?.[1] }
  }
  const STATES = {
    finished: { status: { kind: "finished" }, passes: 1 },
    failed: { status: { kind: "failed", reason: "tests red" }, passes: 1 },
    running: { status: { kind: "running" }, passes: 1 },
    waiting: { status: { kind: "waiting", until: "2026-12-18T00:00:00.000Z" }, passes: 1 },
    "timed-out": { status: { kind: "timed-out", reason: "no answer" }, passes: 1 },
    stopped: { status: { kind: "stopped" }, passes: 1 },
    queued: { status: { kind: "queued", holders: [{ runId: "r2", flowId: "merge", nodeId: "review" }, { runId: "r3", flowId: "research", nodeId: "read" }] }, passes: 0 },
  }

  it("shows a pip for each status, with no text and the reason in its title", () => {
    for (const [kind, run] of Object.entries(STATES)) {
      const p = pip(card(run))
      expect(p.status).toBe(kind)
      // Only the SVG's own title holds text.
      expect(p.inner.replace(/<title>.*?<\/title>/, "").replace(/<[^>]*>/g, "")).toBe("")
    }
    expect(pip(card(STATES.failed)).title).toBe("tests red")
    expect(pip(card(STATES["timed-out"])).title).toBe("no answer")
    expect(pip(card(STATES.waiting)).title).toBe("until 2026-12-18T00:00:00.000Z")
    expect(pip(card(STATES.queued)).title).toBe("Waiting for an agent slot, held by Runs: r2 (merge), r3 (research)")
  })

  it("draws each status's pip in its own fill and glyph, so none needs its colour to be told apart", () => {
    const glyphs = Object.values(STATES).map(run => pip(card(run)).inner.replace(/<title>.*?<\/title>/, "").replace(/ fill="[^"]*"/g, "").replace(/ stroke="[^"]*"/g, ""))
    // Waiting and timed out share the clock, one dark on a light pip and the other light on a dark one.
    expect(new Set(glyphs).size).toBe(6)
    // Queued is neither running's spinner nor a person's clock: three dots in a grey ring.
    expect(pip(card(STATES.queued)).inner).toMatch(/fill="#24242a" stroke="#8a8a96"/)
    expect(pip(card(STATES.queued)).inner.match(/r="1.3"/g)).toHaveLength(3)
    expect(pip(card(STATES.queued)).inner).not.toContain("run-spin")
    expect(pip(card(STATES.waiting)).inner).toMatch(/fill="#f7e463".*stroke="#111113"/)
    expect(pip(card(STATES["timed-out"])).inner).toMatch(/fill="#3a3a42".*stroke="currentColor"/)
    // currentColor is the base content colour, #ececf1.
    expect(pip(card(STATES["timed-out"])).tag).toContain("text-base-content")
    expect(pip(card(STATES.finished)).inner).toContain('fill="#7be0a6"')
    expect(pip(card(STATES.failed)).inner).toContain('fill="#ff6b4e"')
    expect(pip(card(STATES.running)).inner).toMatch(/fill="#24242a" stroke="#3a3a42"/)
    expect(pip(card(STATES.waiting)).inner).toContain('fill="#f7e463"')
    expect(pip(card(STATES.running)).inner).toContain("run-spin")
    expect(pip(card(STATES.stopped)).inner).not.toContain("run-spin")
  })

  it("centres the pip on the shape's top-right corner, 18px across", () => {
    // An agent is a 188px process: its pip's centre is (180, 0).
    expect(pip(card(STATES.running)).tag).toContain("left:171px;top:-9px;width:18px;height:18px")
    // A gate's hexagon is 196 by 60: inside its point at (176, 0).
    expect(pip(card(STATES.running, "gate")).tag).toContain("left:167px;top:-9px")
  })

  it("counts passes only once a loop sends the Run back, in a chip beside the pip", () => {
    expect(card(STATES.finished)).not.toContain("run-passes")
    const html = card({ status: { kind: "running" }, passes: 3 })
    const chip = html.match(/<span[^>]*data-testid="run-passes"[^>]*>([^<]*)<\/span>/)
    expect(chip?.[1]).toBe("×3")
    // Its left edge 7px right of the pip's centre, 24 by 14, centred on it.
    expect(chip?.[0]).toContain("left:187px;top:-7px;width:24px;height:14px")
  })

  it("shows no pip outside a Run", () => expect(card()).not.toContain("run-pip"))

  it("keeps the pip out of the text, so the Node keeps its size", () => {
    const html = card(STATES.running)
    const text = html.slice(html.indexOf('data-testid="node-text"'), html.indexOf("</h3>"))
    expect(text).not.toContain("run-pip")
    expect(html.match(/^<div class="relative" style="([^"]*)"/)?.[1]).toBe("width:188px;height:80px")
    expect(card().match(/^<div class="relative" style="([^"]*)"/)?.[1]).toBe("width:188px;height:80px")
  })

  it("marches only a running Node's own line", () => {
    const running = line(card(STATES.running))
    expect(running.cls).toContain("stroke-node-agent/85")
    expect(running.cls).toContain("run-march")
    expect(running.tag).toContain('stroke-dasharray="7 4"')
    for (const run of [STATES.finished, STATES.waiting, undefined]) {
      expect(card(run)).not.toContain("run-march")
      expect(card(run)).not.toContain("stroke-dasharray")
    }
  })

  it("draws a failed Node's line red at 2px over a red tint", () => {
    const shape = line(card(STATES.failed))
    expect(shape.cls).toBe("fill-[#ff6b4e]/13 stroke-[#ff6b4e]")
    expect(shape.tag).toContain('stroke-width="2"')
  })

  it("keeps a waiting human's timeout label beside its pip, with the handle where TIMEOUT_AT puts it", () => {
    const html = card(STATES.waiting, "human")
    expect(pip(html).title).toBe("until 2026-12-18T00:00:00.000Z")
    const timeout = html.match(/<div[^>]*data-handleid="timeout"[^>]*>.*?<\/div>/)?.[0] ?? ""
    expect(timeout).toContain('<span class="handle-label">timeout</span>')
    expect(timeout).toContain(`left:${TIMEOUT_AT * 100}%`)
    // Its name reads leftward, away from the corner the pip takes.
    const css = readFileSync(new URL("../app.css", import.meta.url), "utf8")
    const at = css.indexOf(".react-flow__handle-top.handle-timeout .handle-label {")
    expect(css.slice(at, css.indexOf("}", at))).toMatch(/left:\s*auto;[\s\S]*right:\s*calc\(50% \+ 8px\);/)
  })
})

describe("an End on a Run", () => {
  const card = (node: FlowNode, data: { run?: unknown; untouched?: boolean }) =>
    renderToStaticMarkup(<ReactFlowProvider><NodeCard {...({ id: node.id, data: { node, invalid: false, ...data }, selected: false } as unknown as NodeProps<StepNode>)} /></ReactFlowProvider>)
  const status = (html: string) => html.match(/data-testid="run-pip"[^>]*data-status="([^"]*)"/)?.[1] ?? html.match(/data-status="([^"]*)"[^>]*data-testid="run-pip"/)?.[1]
  const failedEnd = { ...draftNode("end"), outcome: "failed", reason: "docs-site fail" } as FlowNode
  const finished = { status: { kind: "finished" }, passes: 1 }

  it("shows a reached failed End as failed, with the failed outline, never green", () => {
    const html = card(failedEnd, { run: finished })
    expect(status(html)).toBe("failed")
    expect(html).toMatch(/data-testid="run-pip"[^>]*title="docs-site fail"|title="docs-site fail"[^>]*data-testid="run-pip"/)
    expect(html).not.toContain("#7be0a6")
    expect(line(html).cls).toContain("stroke-[#ff6b4e]")
  })

  it("shows a reached End that succeeded as finished", () => {
    expect(status(card(draftNode("end"), { run: finished }))).toBe("finished")
  })

  it("shows no outcome on an End the Run never reached", () => {
    for (const node of [failedEnd, draftNode("end")]) {
      const html = card(node, { untouched: true })
      expect(html).not.toContain("run-pip")
      expect(html).not.toContain("docs-site fail")
      expect(html).toMatch(/<span class="[^"]*text-node-end">End<\/span>/)
      expect(line(html).cls).not.toContain("#ff6b4e")
    }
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
    return Number(tag.match(new RegExp(`[";]${prop}:(-?[\\d.]+)px`))?.[1])
  }

  it.each(NODE_TYPES)("draws a %s at its name's size, whether or not a Run is live", type => {
    const node = draftNode(type)
    const long = { ...node, label: LONG }
    const css = ({ width, height }: { width: number; height: number }) => `width:${width}px;height:${height}px`
    // A decision's name is outside its diamond, so it alone never grows.
    if (type === "decision") expect(nodeSize(long)).toEqual(nodeSize(node))
    else expect(nodeSize(long).height).toBeGreaterThan(nodeSize(node).height)
    expect(size(card(long))).toBe(css(nodeSize(long)))
    expect(LONG.length).toBeGreaterThanOrEqual(58)
    for (const html of [card(node), card(node, { status: { kind: "running" }, passes: 2 })]) {
      expect(size(html)).toBe(css(nodeSize(node)))
      expect(html.slice(html.indexOf('data-testid="node-text"'), html.indexOf("</h3>"))).not.toContain("run-pip")
    }
  })

  it.each(NODE_TYPES.filter(t => t !== "decision"))("puts a %s's name 36px right of its chip's left edge, up to four lines, with the whole label on hover", type => {
    const html = card({ ...draftNode(type), label: LONG })
    expect(px(html, "node-text", "left") - px(html, "node-chip", "left")).toBe(36)
    expect(px(html, "node-chip", "width")).toBe(26)
    expect(html).toContain(`<h3 title="${LONG}" class="line-clamp-4 text-[13px] leading-[15px] font-semibold break-words text-base-content">${LONG}</h3>`)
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
    expect(card(draftNode(type))).toContain(`<span class="text-[11px] leading-[14px] font-medium text-node-${type}">${typeName(type)}</span>`)
  })

  it("follows an agent's type word with its skills, on one line that never wraps", () => {
    const html = card({ ...draftNode("agent"), skills: ["tdd", "review"] } as FlowNode)
    expect(html).toMatch(/<div class="flex items-center gap-1 overflow-hidden whitespace-nowrap"><span class="[^"]*text-node-agent">Agent<\/span><span class="inline-flex h-\[14px\][^>]*>tdd<\/span><span[^>]*>review<\/span><\/div>/)
  })

  it("shows a trigger's event instead of its type word", () => {
    const html = card({ ...draftNode("trigger"), source: "adapter", adapter: "tracker", event: "issue.ready", config: {} } as FlowNode)
    expect(html).toContain('<span class="truncate font-mono text-[10.5px] leading-[14px] text-[#9a9aa6]">issue.ready</span>')
    expect(html).not.toContain(">Trigger</span>")
  })

  it("centres a decision's chip, and its name above it, up to four lines, with no detail line", () => {
    const html = card({ ...draftNode("decision"), label: LONG })
    expect(px(html, "node-chip", "width")).toBe(28)
    expect(px(html, "node-text", "top") + 60).toBeLessThan(0)
    expect(html).toContain(`<h3 title="${LONG}" class="line-clamp-4 text-center text-[13px] leading-[15px] font-semibold break-words text-base-content">${LONG}</h3>`)
    expect(html).not.toContain(">Decision</span>")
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

describe("zoomed out", () => {
  const css = readFileSync(new URL("../app.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
  // Every declaration block a selector takes part in, a comma list's included.
  const far = (selector: string) => {
    const at = `.react-flow[data-zoom="far"] ${selector}`
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1]!.split(",").map(s => s.trim()).includes(at)).map(m => m[2]).join("\n")
  }
  const card = (type: NodeType, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(<ReactFlowProvider><NodeCard {...({ id: type, data: { node: draftNode(type), invalid: false, ...extra }, selected: true } as unknown as NodeProps<StepNode>)} /></ReactFlowProvider>)

  it("hides every word: names, port names, limits, Edge labels and pass counts", () => {
    for (const s of [".node-text", ".handle-label", ".limit-chip", ".react-flow__edge-textwrapper", ".run-passes"]) expect(far(s), s).toMatch(/display:\s*none;/)
  })

  it("centres a 40px chip, radius 11, with a 26px icon at stroke 2.4", () => {
    const chip = far(".node-chip")
    expect(chip).toMatch(/width:\s*40px !important;/)
    expect(chip).toMatch(/height:\s*40px !important;/)
    expect(chip).toMatch(/border-radius:\s*11px !important;/)
    expect(chip).toMatch(/left:\s*50% !important;/)
    expect(chip).toMatch(/top:\s*50% !important;/)
    expect(chip).toMatch(/translate\(-50%, -50%\)/)
    expect(far(".node-chip svg")).toMatch(/width:\s*26px;[\s\S]*height:\s*26px;[\s\S]*stroke-width:\s*2.4;/)
    expect(far('.node-chip[data-shape="cylinder"]')).toMatch(/top:\s*calc\(50% \+ 4px\) !important;/)
  })

  it("draws lines 2.2 times as heavy", () => {
    expect(far(".node-line")).toMatch(/stroke-width:\s*3.3px;/)
    expect(far('.node-shape[data-type="end"] .node-line')).toMatch(/stroke-width:\s*6.6px;/)
    expect(far(".node-ring")).toMatch(/stroke-width:\s*26px;/)
    expect(far(".node-ring-gap")).toMatch(/stroke-width:\s*16.5px;/)
    expect(far(".react-flow__edge-path")).toMatch(/stroke-width:\s*5.5;/)
    expect(far(".edge-flow")).toMatch(/stroke-width:\s*11;/)
    expect(far(".react-flow__edge.edge-taken .react-flow__edge-path")).toMatch(/stroke-width:\s*6.6;/)
    expect(far(".react-flow__arrowhead polyline")).toMatch(/scale\(2.2\)/)
    expect(far(".react-flow__handle.handle-out")).toMatch(/width:\s*17.6px;/)
  })

  it("puts a 26px pip on the box's corner, 4px in", () => {
    const pip = far(".run-pip")
    expect(pip).toMatch(/width:\s*26px !important;/)
    expect(pip).toMatch(/left:\s*var\(--pip-far-left\) !important;/)
    expect(pip).toMatch(/top:\s*var\(--pip-far-top\) !important;/)
    const html = card("agent", { run: { status: { kind: "finished" }, passes: 1 } })
    // An agent's box is 188px wide: centred at (184, 4) less the 13px radius.
    expect(html).toMatch(/class="[^"]*\brun-pip\b[^"]*"[^>]*style="[^"]*--pip-far-left:171px;--pip-far-top:-9px/)
  })

  it("carries the class hooks the rules reach", () => {
    const html = card("store")
    for (const hook of ["node-text", "node-chip", "node-shape", "node-line", "node-ring", "node-ring-gap"]) expect(html, hook).toMatch(new RegExp(`class="[^"]*\\b${hook}\\b`))
    expect(html).toContain('data-shape="cylinder"')
    expect(card("end")).toContain('data-type="end"')
    expect(card("agent", { run: { status: { kind: "finished" }, passes: 3 } })).toMatch(/class="[^"]*\brun-passes\b/)
  })
})

describe("NodeCard on a Run of a subflow with each", () => {
  const card = (progress?: unknown) => {
    const node = { ...draftNode("subflow"), each: "trigger.items" }
    const run = { status: { kind: "running" }, passes: 1, ...(progress !== undefined && { progress }) }
    return renderToStaticMarkup(<ReactFlowProvider><NodeCard {...({ id: node.id, data: { node, invalid: false, run }, selected: false } as unknown as NodeProps<StepNode>)} /></ReactFlowProvider>)
  }

  it("shows how many of its child Runs have ended, and how many failed", () => {
    expect(card({ done: 7, total: 10, failed: 2, children: [] })).toContain(">7/10 · 2 failed<")
    expect(card({ done: 3, total: 10, failed: 0, children: [] })).toContain(">3/10<")
    expect(card()).not.toMatch(/\d+\/\d+/)
  })

  it("keeps its subtitle with one child Run, which needs no count", () => {
    expect(card({ done: 1, total: 1, failed: 0, children: [{ index: 0, runId: "c", status: "succeeded" }] })).not.toMatch(/\d+\/\d+/)
  })
})

describe("a Subflow on the canvas", () => {
  const card = (node: FlowNode, subflow?: boolean) => {
    const props = { id: node.id, data: { node, invalid: false, ...(subflow && { subflow }) }, selected: false } as unknown as NodeProps<StepNode>
    return renderToStaticMarkup(<ReactFlowProvider><NodeCard {...props} /></ReactFlowProvider>).replace(/<[^>]+>/g, " ")
  }
  const trigger = { ...draftNode("trigger", "inputs"), label: "Inputs", inputs: [{ key: "pr", type: "number", required: true }, { key: "dryRun", type: "boolean", required: false }] } as FlowNode

  it("reads Inputs on its trigger, with the input keys", () => {
    expect(card(trigger, true)).toContain("Inputs: pr, dryRun")
    expect(card(trigger)).not.toContain("Inputs: pr")
  })

  it("shows an Outputs card with the output keys", () => {
    const html = renderToStaticMarkup(<ReactFlowProvider><OutputsCard {...({ id: OUTPUTS_ID, data: { outputs: [{ key: "approved", type: "boolean", value: "" }] }, selected: false } as unknown as NodeProps<OutputsNode>)} /></ReactFlowProvider>)
    expect(html).toContain("Outputs")
    expect(html).toContain("approved")
  })

  it("has an Outputs card only for a Subflow", () => {
    const flow = { ...emptyFlow([], "subflow"), outputs: [{ key: "approved", type: "boolean" as const, value: "" }] }
    expect(outputsCard(flow)).toMatchObject({ id: OUTPUTS_ID, type: "outputs", data: { outputs: flow.outputs }, draggable: false, deletable: false, selectable: false })
    expect(outputsCard(emptyFlow())).toBeUndefined()
  })
})

describe("a store Node's undo mark", () => {
  const card = (node: FlowNode) => renderToStaticMarkup(<ReactFlowProvider><NodeCard {...({ id: node.id, data: { node, invalid: false }, selected: false } as unknown as NodeProps<StepNode>)} /></ReactFlowProvider>)
  const store = { ...draftNode("store"), adapter: "github", op: "openPullRequest" } as FlowNode

  it("shows ↶ once the Node has an undo, naming its op", () => {
    expect(card(store)).not.toContain("Undo: ")
    expect(card({ ...store, undo: { op: "closePullRequest", args: {} } } as FlowNode)).toContain('title="Undo: closePullRequest"')
  })

  it("is the one corner mark a zoomed-out silhouette keeps", () => {
    const css = readFileSync(new URL("../app.css", import.meta.url), "utf8")

    expect(css).toMatch(/\[data-zoom="far"\] \.undo-near[^{]*\{\s*display: none/)
    expect(css).toMatch(/\[data-zoom="far"\] \.undo-far\s*\{\s*display: flex/)
  })
})
