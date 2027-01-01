import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Node, NODE_TYPES, validateFlow, type FlowNode, type OutputCatalog } from "@fl0/graph"
import { ended } from "@fl0/graph/testing"
import { describe, expect, it } from "vitest"
import { draftNode } from "../lib/draft.ts"
import { iconFor, NodeChip, NodeIcon } from "./icons.tsx"

const icon = (body: string) => ({ viewBox: "0 0 24 24", body })
const catalog: OutputCatalog = {
  github: { ops: {}, triggers: {}, icon: icon("<path d=\"G\"/>") },
  itsaplan: { ops: {}, triggers: {}, icon: { viewBox: "0 0 32 32", body: "<circle r=\"6\"/>" } },
  rocketchat: { ops: {}, triggers: {}, icon: icon("<path d=\"R\"/>") },
  bare: { ops: {}, triggers: {} },
}

const node = (fields: Record<string, unknown>): FlowNode => Node.parse({ id: "n", label: "N", x: 0, y: 0, ...fields })
const lucide = (name: string) => ({ kind: "lucide", name })
const brand = (name: string) => ({ kind: "brand", name })

describe("iconFor", () => {
  it.each([
    ["agent", { type: "agent", prompt: "", output: {} }, brand("claude")],
    ["github store", { type: "store", adapter: "github", op: "x" }, { kind: "adapter", icon: catalog.github!.icon }],
    ["github trigger", { type: "trigger", source: "adapter", adapter: "github", event: "x" }, { kind: "adapter", icon: catalog.github!.icon }],
    ["itsaplan store", { type: "store", adapter: "itsaplan", op: "x" }, { kind: "adapter", icon: catalog.itsaplan!.icon }],
    ["itsaplan trigger", { type: "trigger", source: "adapter", adapter: "itsaplan", event: "x" }, { kind: "adapter", icon: catalog.itsaplan!.icon }],
    ["rocketchat store", { type: "store", adapter: "rocketchat", op: "x" }, { kind: "adapter", icon: catalog.rocketchat!.icon }],
    ["rocketchat trigger", { type: "trigger", source: "adapter", adapter: "rocketchat", event: "x" }, { kind: "adapter", icon: catalog.rocketchat!.icon }],
    ["cron trigger", { type: "trigger", source: "cron", cron: "* * * * *" }, lucide("Clock")],
    ["manual trigger", { type: "trigger", source: "manual" }, lucide("Play")],
    ["script", { type: "script", cmd: ["true"] }, lucide("SquareTerminal")],
    ["gate", { type: "gate", cmd: ["true"] }, lucide("ShieldCheck")],
    ["expr decision", { type: "decision", mode: "expr", expr: "true" }, lucide("Split")],
    ["judge decision", { type: "decision", mode: "judge", rubric: "good?" }, lucide("Scale")],
    ["ui human", { type: "human", channels: [{ type: "ui" }], question: "", timeoutMin: 60 }, lucide("User")],
    ["telegram human", { type: "human", channels: [{ type: "ui" }, { type: "telegram" }], question: "", timeoutMin: 60 }, brand("telegram")],
    ["rocketchat human", { type: "human", channels: [{ type: "ui" }, { type: "rocketchat", room: "x" }], question: "", timeoutMin: 60 }, lucide("User")],
    ["subflow", { type: "subflow", flow: "x" }, lucide("Workflow")],
  ])("%s", (_, fields, expected) => {
    expect(iconFor(node(fields), catalog)).toEqual(expected)
  })

  it.each([
    ["an adapter with no icon", { type: "store", adapter: "bare", op: "x" }],
    ["an unknown adapter", { type: "store", adapter: "nope", op: "x" }],
    ["no adapter yet", { type: "store", adapter: "", op: "" }],
    ["a trigger on an adapter with no icon", { type: "trigger", source: "adapter", adapter: "bare", event: "x" }],
    ["a trigger with no adapter yet", { type: "trigger", source: "adapter" }],
  ])("gives the plug for %s", (_, fields) => {
    expect(iconFor(node(fields), catalog)).toEqual(lucide("Plug"))
  })

  it("gives the plug before the catalog loads", () => {
    expect(iconFor(node({ type: "store", adapter: "github", op: "x" }))).toEqual(lucide("Plug"))
  })

  it("gives every palette entry the icon of the node it creates", () => {
    expect(Object.fromEntries(NODE_TYPES.map(t => [t, iconFor(draftNode(t), catalog)]))).toEqual({
      trigger: lucide("Play"), agent: brand("claude"), script: lucide("SquareTerminal"), gate: lucide("ShieldCheck"),
      decision: lucide("Split"), store: lucide("Plug"), human: lucide("User"), subflow: lucide("Workflow"),
      end: lucide("CircleCheck"),
    })
  })

  it("gives a failed End a cross", () => {
    expect(iconFor({ ...draftNode("end"), outcome: "failed" } as never, catalog)).toEqual(lucide("CircleX"))
  })
})

describe("NodeIcon", () => {
  const render = (fields: Record<string, unknown>) => renderToStaticMarkup(createElement(NodeIcon, { node: node(fields), catalog }))

  it.each([
    ["lucide", { type: "script", cmd: ["true"] }],
    ["brand", { type: "agent", prompt: "", output: {} }],
    ["adapter", { type: "store", adapter: "itsaplan", op: "x" }],
  ])("draws a %s icon at 20px, hidden from assistive tech", (_, fields) => {
    const svg = render(fields)
    expect(svg).toMatch(/^<svg[^>]*aria-hidden="true"/)
    expect(svg).toMatch(/^<svg[^>]*width="20"[^>]*height="20"|^<svg[^>]*height="20"[^>]*width="20"/)
  })

  it("draws an adapter's own markup in its own viewBox, in the theme colour", () => {
    const svg = render({ type: "store", adapter: "itsaplan", op: "x" })
    expect(svg).toContain('viewBox="0 0 32 32"')
    expect(svg).toContain('fill="currentColor"')
    expect(svg).toContain('<circle r="6"/>')
  })
})

describe("NodeChip", () => {
  const chip = (n: FlowNode, props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(NodeChip, { node: n, catalog, ...props }))

  it.each(NODE_TYPES)("fills a %s's chip with its type's hue and draws its icon in the canvas colour", type => {
    const html = chip(draftNode(type))
    expect(html).toMatch(new RegExp(`^<span class="[^"]*\\bbg-node-${type}\\b[^"]*\\btext-\\[#111113\\]`))
    expect(html).toContain("width:26px;height:26px;border-radius:7px")
    expect(html).toMatch(/<svg[^>]*width="16"/)
  })

  it("fills a failed End's chip with the failure colour", () => {
    const html = chip({ ...draftNode("end"), outcome: "failed" } as FlowNode)
    expect(html).toContain("bg-[#ff6b4e]")
    expect(html).not.toContain("bg-node-end")
  })

  it("draws a Lucide icon with a 2.3 stroke, so it reads dark on the hue", () => {
    expect(chip(node({ type: "script", cmd: ["true"] }))).toContain('stroke-width="2.3"')
    expect(renderToStaticMarkup(createElement(NodeIcon, { node: node({ type: "script", cmd: ["true"] }) }))).toContain('stroke-width="2"')
  })

  it.each([
    ["brand", { type: "agent", prompt: "", output: {} }],
    ["adapter", { type: "store", adapter: "itsaplan", op: "x" }],
  ])("fills a %s icon with the chip's dark colour", (_, fields) => {
    expect(chip(node(fields))).toMatch(/<svg[^>]*fill="currentColor"/)
  })

  it("takes the palette's smaller size, icon and radius, and a place", () => {
    const html = chip(draftNode("gate"), { size: 20, icon: 13, radius: 5.5, style: { left: 21, top: 11 }, className: "absolute" })
    expect(html).toContain("width:20px;height:20px;border-radius:5.5px;left:21px;top:11px")
    expect(html).toMatch(/<svg[^>]*width="13"/)
    expect(html).toMatch(/^<span class="[^"]*\babsolute\b/)
  })
})

describe("a Flow saved with the old one-channel human node", () => {
  it("loads with its channel as a list, and keeps its icon", () => {
    const result = validateFlow(ended({
      id: "old", name: "Old", version: 1, policy: { budgetUsd: 1 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
        { id: "ask", type: "human", label: "Ask", channel: "telegram", question: "Ok?", timeoutMin: 5, x: 0, y: 0 },
      ],
      edges: [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } }],
    }))
    const ask = result.ok ? result.flow.nodes[1]! : undefined

    expect(ask).toMatchObject({ channels: [{ type: "telegram" }] })
    expect(iconFor(ask!, catalog)).toEqual(brand("telegram"))
  })
})
