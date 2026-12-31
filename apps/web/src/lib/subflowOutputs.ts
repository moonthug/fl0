import type { FlowNode, ValidationContext } from "@fl0/graph"
import type { FlowSummary } from "./api.ts"
import type { SubflowOutputs } from "./templateSuggest.ts"

// Each Subflow's declared outputs by its id, for template suggestions.
export function outputsById(subflows: readonly FlowSummary[]): SubflowOutputs {
  return Object.fromEntries(subflows.map(s => [s.id, s.outputs ?? []]))
}

// Each Subflow as validate needs it to check a subflow Node's input: only its manual trigger's inputs, which /api/flows lists.
// A Flow without kind is left out, as its inputs aren't listed and validate skips a child it isn't given.
export function childFlows(list: readonly FlowSummary[]): NonNullable<ValidationContext["flows"]> {
  return Object.fromEntries(list.filter(f => f.ok && f.kind === "subflow").map(f => {
    const trigger = { id: "inputs", type: "trigger", label: "Inputs", source: "manual", x: 0, y: 0, inputs: f.inputs ?? [] } as FlowNode

    return [f.id, { kind: "subflow" as const, nodes: [trigger] }]
  }))
}
