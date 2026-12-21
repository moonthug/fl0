import { RETRY_TYPES, type Flow, type FlowNode } from "@fl0/graph"
import type { FlowLimits, FolderLimits } from "./config.ts"

export type LimitsProblem = { path: string; message: string }

const article = (type: string) => (/^[aeiou]/.test(type) ? "an" : "a")
const noBudget = (node: FlowNode) => `${node.id} is ${article(node.type)} ${node.type} node, and only an agent node has a budget`
const noRetry = (node: FlowNode) => `${node.id} is ${article(node.type)} ${node.type} node, which has no retry`

// What in fl0.yaml's limits names a Flow, a Node or a field that isn't there, as fl0 validate reports it.
export function limitsProblems(limits: FolderLimits, flows: Flow[], flowsDir: string): LimitsProblem[] {
  return Object.entries(limits).flatMap(([flowId, l]): LimitsProblem[] => {
    const flow = flows.find(f => f.id === flowId)
    if (!flow) return [{ path: `limits.${flowId}`, message: `no Flow ${flowId} in ${flowsDir}` }]

    return Object.entries(l.nodes ?? {}).flatMap(([nodeId, n]): LimitsProblem[] => {
      const at = `limits.${flowId}.nodes.${nodeId}`
      const node = flow.nodes.find(x => x.id === nodeId)
      if (!node) return [{ path: at, message: `${flowId} has no Node ${nodeId}` }]

      return [
        ...(n.budgetUsd !== undefined && node.type !== "agent" ? [{ path: `${at}.budgetUsd`, message: noBudget(node) }] : []),
        ...(n.maxAttempts !== undefined && !RETRY_TYPES.includes(node.type) ? [{ path: `${at}.maxAttempts`, message: noRetry(node) }] : []),
      ]
    })
  })
}

// The part of a Flow's fl0.yaml limits it can take, so a stale fl0.yaml never stops a Run; undefined when nothing is left.
export function limitsFor(flow: Flow, limits: FlowLimits | undefined): FlowLimits | undefined {
  if (!limits) return undefined
  const nodes: NonNullable<FlowLimits["nodes"]> = {}
  for (const [nodeId, n] of Object.entries(limits.nodes ?? {})) {
    const node = flow.nodes.find(x => x.id === nodeId)
    if (!node) continue
    const kept = {
      ...(n.budgetUsd !== undefined && node.type === "agent" && { budgetUsd: n.budgetUsd }),
      ...(n.maxAttempts !== undefined && RETRY_TYPES.includes(node.type) && { maxAttempts: n.maxAttempts }),
    }
    if (Object.keys(kept).length) nodes[nodeId] = kept
  }
  const fitted = { ...(limits.budgetUsd !== undefined && { budgetUsd: limits.budgetUsd }), ...(Object.keys(nodes).length && { nodes }) }

  return Object.keys(fitted).length ? fitted : undefined
}

// Each id in fl0.yaml's flows.off that isn't a Flow in the folder, as fl0 validate reports it.
export function offProblems(off: readonly string[], flows: Flow[], flowsDir: string): LimitsProblem[] {
  return off.filter(id => !flows.some(f => f.id === id)).map(id => ({ path: "flows.off", message: `no Flow ${id} in ${flowsDir}` }))
}
