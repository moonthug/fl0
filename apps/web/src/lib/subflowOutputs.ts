import type { FlowNode, ValidationContext } from "@fl0/graph"
import type { FlowSummary } from "./api.ts"
import type { SubflowOutputs } from "./templateSuggest.ts"

// Each Subflow's declared outputs by its id, for template suggestions.
export function outputsById(subflows: readonly FlowSummary[]): SubflowOutputs {
  return Object.fromEntries(subflows.map(s => [s.id, s.outputs ?? []]))
}

// Each child as validate needs it to check a subflow Node: a Subflow's manual trigger inputs, which /api/flows lists, and an explicit Flow's kind, so running one is an issue.
// A Flow without kind is left out, as its inputs aren't listed and validate skips a child it isn't given.
export function childFlows(list: readonly FlowSummary[]): NonNullable<ValidationContext["flows"]> {
  return Object.fromEntries(list.filter(f => f.ok && !f.kindless && f.kind !== undefined).map(f => {
    if (f.kind === "flow") return [f.id, { kind: "flow" as const, nodes: [] }]
    const trigger = { id: "inputs", type: "trigger", label: "Inputs", source: "manual", x: 0, y: 0, inputs: f.inputs ?? [] } as FlowNode

    return [f.id, { kind: "subflow" as const, nodes: [trigger] }]
  }))
}
