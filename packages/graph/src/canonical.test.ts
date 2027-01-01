import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { canonicalFlow } from "./canonical.ts"
import { Flow } from "./schema.ts"

const at = { x: 0, y: 0 }
const flow = (version: number, prompt = "Fix it") =>
  Flow.parse({
    id: "demo",
    name: "Demo",
    version,
    policy: { budgetUsd: 1 },
    nodes: [{ id: "start", type: "trigger", label: "Go", source: "manual", ...at }, { id: "fix", type: "agent", label: "Fix", prompt, output: { type: "object" }, ...at }],
    edges: [{ id: "s-fix", from: { node: "start", port: "out" }, to: { node: "fix", port: "in" } }],
  })

// The same value with every object's keys in reverse order.
const reversed = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(reversed) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reversed(v)])) : value

describe("canonicalFlow", () => {
  it("is the same for a graph saved under another version", () => {
    expect(canonicalFlow(flow(15))).toBe(canonicalFlow(flow(14)))
  })

  it("is the same whatever the key order, and with a key left undefined", () => {
    const shuffled = { ...(reversed(flow(14)) as Flow), description: undefined }

    expect(canonicalFlow(shuffled)).toBe(canonicalFlow(flow(14)))
  })

  it("differs when a prompt changes", () => {
    expect(canonicalFlow(flow(14, "Fix it properly"))).not.toBe(canonicalFlow(flow(14)))
  })

  it("is the same when a Node moves or an Edge bends, so a layout-only save under a new version reads as the version it came from", () => {
    const f = flow(14)
    const moved = { ...flow(15), nodes: f.nodes.map(n => (n.id === "fix" ? { ...n, x: 240, y: 360 } : n)) }
    const bent = { ...flow(15), edges: f.edges.map(e => ({ ...e, points: [{ x: 10, y: 20 }] })) }

    expect(canonicalFlow(moved)).toBe(canonicalFlow(f))
    expect(canonicalFlow(bent)).toBe(canonicalFlow(f))
  })

  it("still differs when an Edge's label changes, which is shown but isn't layout", () => {
    const f = flow(14)

    expect(canonicalFlow({ ...f, edges: f.edges.map(e => ({ ...e, label: "go" })) })).not.toBe(canonicalFlow(f))
  })

  it("keeps array order, which is part of the graph", () => {
    const f = flow(1)

    expect(canonicalFlow({ ...f, nodes: [...f.nodes].reverse() })).not.toBe(canonicalFlow(f))
  })
})

// @fl0/graph runs in the browser, so no module in it may import from node:.
describe("@fl0/graph", () => {
  it("has no node: import outside its tests", () => {
    const dir = import.meta.dirname
    const sources = readdirSync(dir).filter(f => f.endsWith(".ts") && !f.endsWith(".test.ts"))

    expect(sources).toContain("canonical.ts")
    expect(sources.filter(f => /from\s+["']node:/.test(readFileSync(join(dir, f), "utf8")))).toEqual([])
  })
})
