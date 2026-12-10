// Every span name and attribute key fl0 exports, in one place: the GenAI agent conventions are in Development status and may be renamed.
export const SPAN = {
  run: (flowId: string) => `fl0.run ${flowId}`,
  agent: (nodeId: string) => `invoke_agent ${nodeId}`,
  node: (nodeId: string) => `fl0.node ${nodeId}`,
} as const

export const EVENT = {
  edgeTaken: "fl0.edge.taken",
  retrying: "fl0.node.retrying",
} as const

export const ATTR = {
  runId: "fl0.run.id",
  runStatus: "fl0.run.status",
  runWaiting: "fl0.run.waiting",
  runResumed: "fl0.run.resumed",
  nodeWaiting: "fl0.node.waiting",
  flowId: "fl0.flow.id",
  flowVersion: "fl0.flow.version",
  nodeId: "fl0.node.id",
  nodeType: "fl0.node.type",
  costUsd: "fl0.cost.usd",
  edgeId: "fl0.edge.id",
  edgeTraversal: "fl0.edge.traversal",
  attempt: "fl0.node.attempt",
  errorType: "error.type",
  genAiOperation: "gen_ai.operation.name",
  genAiAgentName: "gen_ai.agent.name",
  genAiRequestModel: "gen_ai.request.model",
} as const

export const INVOKE_AGENT = "invoke_agent"
