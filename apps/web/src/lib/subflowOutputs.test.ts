import { describe, expect, it } from "vitest"
import { Flow, validateFlow } from "@fl0/graph"
import type { FlowSummary } from "./api.ts"
import { childFlows } from "./subflowOutputs.ts"

const list: FlowSummary[] = [
  { id: "check", name: "Check", ok: true, enabled: true, kind: "subflow", inputs: [{ key: "ticket", type: "string", required: true }], outputs: [] },
  { id: "plain", name: "Plain", ok: true, enabled: true, kind: "flow" },
  { id: "broken", name: "broken", ok: false, enabled: false },
]
const parent = (input: Record<string, string>) => Flow.parse({
  id: "parent", name: "Parent", version: 1, policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
    { id: "run", type: "subflow", label: "Run", flow: "check", input, x: 0, y: 0 },
  ],
  edges: [{ id: "a", from: "start", to: "run" }],
})

describe("childFlows", () => {
  it("gives each Subflow its declared inputs on a manual trigger, and leaves out Flows it can't speak for", () => {
    const children = childFlows(list)
    expect(Object.keys(children)).toEqual(["check"])
    expect(children.check!.kind).toBe("subflow")
  })

  it("lets validate report a required input a subflow Node doesn't give", () => {
    const missing = validateFlow(parent({}), { flows: childFlows(list) })
    expect(missing.ok ? [] : missing.issues).toContainEqual({ path: "nodes.run.input", message: "run: check needs input ticket" })
    const given = validateFlow(parent({ ticket: "{{trigger.t}}" }), { flows: childFlows(list) })
    expect(given.ok ? [] : given.issues.filter(i => i.path.startsWith("nodes.run.input"))).toEqual([])
  })
})
