import type { Flow, FlowEdge, FlowNode, HumanOptions, NodeType } from "@fl0/graph"
import type { Tokens } from "./providers/runner.ts"

// Where a human node's question was posted: the channel's type and the ref its ask returned.
export type Ask = { channel: string; ref: unknown }

export type NodeSkill = { name: string; source: "repo" | "library"; hash: string }

// An attempt a `cache: "tree"` Node reused: the result event it was read from.
export type CachedFrom = { runId: string; seq: number }

// reusable: false marks a command that didn't run to its own exit, timed out or stopped, so no later attempt reuses it.
type Reuse = { reusable?: false; cacheKey?: string; cached?: CachedFrom }

export type NodeResult =
  | ({ kind: "finished"; output: unknown; costUsd?: number; sessionId?: string; sessionUsd?: number; skills?: NodeSkill[]; tokens?: Tokens } & Reuse)
  // question is what a human node asks, rendered, so the canvas can show it.
  // asks says where each channel posted it; askFailures, the channels that couldn't.
  | { kind: "waiting"; until: Date; question?: string; options?: HumanOptions; asks?: Ask[]; askFailures?: { channel: string; reason: string }[] }
  // cause names the kind of failure for a Flow to route on, such as "agent:error_max_turns"; reason is for people.
  // sessionId is the agent session a failed attempt left, so a retry can resume it rather than start over.
  // resetsAt is when the usage limit behind an agent:usage_limit lifts, which the engine waits for; oneModel, that the provider's other models still work.
  | ({ kind: "failed"; reason: string; cause?: string; costUsd?: number; sessionId?: string; sessionUsd?: number; skills?: NodeSkill[]; tokens?: Tokens; resetsAt?: Date; oneModel?: true } & Reuse)

// One line of what a node did, for people to read back: agent text and tool use, or a command's output.
export type NodeLogEntry =
  | { kind: "text"; text: string }
  // id is the provider's call id, so a result can be paired with its own call.
  | { kind: "tool"; id?: string; tool: string; input: string }
  | { kind: "tool-result"; id?: string; tool?: string; text: string; error?: boolean }
  | { kind: "output"; stream: "stdout" | "stderr"; text: string }
  // A subflow's child Run for item `index` of `total`, logged as it starts and again as it ends.
  | { kind: "child"; index: number; total: number; runId: string; status: SubflowChildStatus }

// "stopped" is a child ended because its subflow node failed, or let go with its parent: not one of the list's failures.
export type SubflowChildStatus = "running" | "succeeded" | "failed" | "stopped"

// What prompt and command templates can read: {{trigger.x}}, {{nodes.<id>.output.y}}, {{run.id}}, {{run.branch}}, {{run.workspace}}, {{run.failure.kind}}, {{run.undone}}, {{edges.<id>.traversals}}.
// A failed node's output is { reason, kind }.
export type TemplateData = {
  run: { id: string; branch?: string; workspace?: string; failure?: { reason: string; kind: string }; undone?: { nodeId: string; op: string; ok: boolean; reason?: string }[] }
  trigger: unknown
  nodes: Record<string, { output: unknown }>
  edges?: Record<string, { traversals: number }>
}

export interface RunContext {
  runId: string
  data: TemplateData
  workspace: string
  // The workspace is a person's own folder, not one the run owns, so they may be changing files in it as the run goes.
  shared?: boolean
  policy: Flow["policy"]
  // What is left of policy.budgetUsd before this node starts, less policy.reserveUsd (none on the fallback path); a node that spends money keeps under it.
  remainingUsd: number
  // The agent session this node last finished with, for `session: "resume"`: in this Run, or else in the previous child Run of the same subflow Node.
  session?: string
  // A session to resume whatever the node's `session` says: set by the engine when it retries an attempt that left one.
  resumeSession?: string
  // The running total recorded for a session this node may resume, so its next attempt is charged only what it adds.
  sessionTotalUsd?: (sessionId: string) => number | undefined
  // The Edges out of this node, each with its Port filled in, so a judge decision knows what it may choose.
  edges?: FlowEdge[]
  // Where a node reports what it is doing as it goes; the engine records each entry.
  log?: (entry: NodeLogEntry) => void
  // How many times the run has already settled this node, so it stays the same across retry attempts of one visit.
  visit?: number
}

export interface Executor<T extends NodeType = NodeType> {
  run(node: Extract<FlowNode, { type: T }>, ctx: RunContext, signal: AbortSignal): Promise<NodeResult>
}

export type Executors = { [T in NodeType]?: Executor<T> }
