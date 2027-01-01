import { describe, expect, it } from "vitest"
import { Flow } from "./schema.ts"

const at = { x: 0, y: 0 }
const flowWith = (node: Record<string, unknown>) => ({
  id: "f", name: "f", version: 1, policy: { budgetUsd: 1 },
  nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, { id: "n", label: "N", shell: "sh", script: "true", ...at, ...node }],
  edges: [{ id: "s-n", from: { node: "start", port: "out" }, to: { node: "n", port: "in" } }],
})

describe("a Node's cache field", () => {
  it("takes \"tree\" or \"off\" on gate and script Nodes, and may be left out", () => {
    expect(Flow.safeParse(flowWith({ type: "gate", cache: "tree" })).success).toBe(true)
    expect(Flow.safeParse(flowWith({ type: "script", cache: "off" })).success).toBe(true)
    expect(Flow.safeParse(flowWith({ type: "gate" })).success).toBe(true)
  })

  it("rejects any other value", () => {
    expect(Flow.safeParse(flowWith({ type: "gate", cache: "bogus" })).success).toBe(false)
  })
})
