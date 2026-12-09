import type { FlowNode, NodeType } from "@fl0/graph"

export type NodeResult =
  | { kind: "finished"; output: unknown; costUsd: number }
  | { kind: "waiting"; until: Date }
  | { kind: "failed"; reason: string }

export interface RunContext {
  runId: string
  trigger: unknown
  nodes: Record<string, { output: unknown }>
  workspace: string
}

export interface Executor<T extends NodeType = NodeType> {
  type: T
  run(node: Extract<FlowNode, { type: T }>, ctx: RunContext, signal: AbortSignal): Promise<NodeResult>
}
