import { useEffect, useState } from "react"
import { api, type FlowSummary } from "./api.ts"
import type { SubflowOutputs } from "./templateSuggest.ts"

// The Subflows /api/flows lists, read once per mount; none while it is read or when the server is away.
export function useSubflows(): FlowSummary[] {
  const [list, setList] = useState<FlowSummary[]>([])
  useEffect(() => {
    let live = true
    // Started in a then, so a lookup that throws at once is caught like one that fails later.
    void Promise.resolve().then(api.flows).then(flows => live && setList((flows ?? []).filter(f => f.ok && f.kind === "subflow")), () => {})
    return () => { live = false }
  }, [])

  return list
}

// Each Subflow's declared outputs by its id, for template suggestions.
export function outputsById(subflows: readonly FlowSummary[]): SubflowOutputs {
  return Object.fromEntries(subflows.map(s => [s.id, s.outputs ?? []]))
}
