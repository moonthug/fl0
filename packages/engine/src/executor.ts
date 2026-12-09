import type { FlowNode, NodeType } from "@fl0/graph"

export type NodeResult =
  | { kind: "finished"; output: unknown; costUsd?: number }
  | { kind: "waiting"; until: Date }
  | { kind: "failed"; reason: string }

// What prompt and command templates can read: {{trigger.x}}, {{nodes.<id>.output.y}}, {{run.id}}.
export type TemplateData = {
  run: { id: string }
  trigger: unknown
  nodes: Record<string, { output: unknown }>
}

export interface RunContext {
  runId: string
  data: TemplateData
  workspace: string
}

export interface Executor<T extends NodeType = NodeType> {
  run(node: Extract<FlowNode, { type: T }>, ctx: RunContext, signal: AbortSignal): Promise<NodeResult>
}

export type Executors = { [T in NodeType]?: Executor<T> }
