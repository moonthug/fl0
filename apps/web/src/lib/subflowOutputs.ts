import type { FlowSummary } from "./api.ts"
import type { SubflowOutputs } from "./templateSuggest.ts"

// Each Subflow's declared outputs by its id, for template suggestions.
export function outputsById(subflows: readonly FlowSummary[]): SubflowOutputs {
  return Object.fromEntries(subflows.map(s => [s.id, s.outputs ?? []]))
}
