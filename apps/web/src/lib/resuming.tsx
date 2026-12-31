import { createContext, useContext, useMemo, type ReactNode } from "react"
import type { FlowNode } from "@fl0/graph"
import type { FlowSummary } from "./api.ts"

// The names of each Flow's agents that resume their session, by Flow id, for the subflow Nodes that run it.
const Resuming = createContext<ReadonlyMap<string, readonly string[]>>(new Map())

export function ResumingProvider({ flows, children }: { flows: FlowSummary[]; children: ReactNode }) {
  const byFlow = useMemo(() => new Map(flows.map(f => [f.id, f.resuming ?? []])), [flows])

  return <Resuming.Provider value={byFlow}>{children}</Resuming.Provider>
}

// The agents a Node carries on with each time it runs again: itself, or those in the Flow it runs.
export function useResuming(node: FlowNode): readonly string[] {
  const byFlow = useContext(Resuming)
  if (node.type === "agent") return node.session === "resume" ? [node.label] : []

  return node.type === "subflow" ? byFlow.get(node.flow) ?? [] : []
}
