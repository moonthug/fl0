import { z } from "zod"

// One rule for every id, so an issue path such as edges.<id>.when splits on dots cleanly and a number in it is always an array index.
export const Id = z.string().regex(/^[a-z][a-z0-9-]*$/, "must be lowercase letters, digits and dashes, starting with a letter")

const Base = z.object({
  id: Id,
  label: z.string(),
  x: z.number(),
  y: z.number(),
  join: z.enum(["any", "all"]).default("any"),
})

const JsonSchema = z.record(z.string(), z.unknown())

// Retries a failed node whose cause is in `on`, before any failure edge: the delay before retry n is min(intervalSec * backoffRate^(n-1), maxDelaySec).
// maxAttempts counts the first attempt too, so 1 means no retry.
export const Retry = z.object({
  maxAttempts: z.number().int().min(1),
  intervalSec: z.number().min(0).default(5),
  backoffRate: z.number().min(1).default(2),
  maxDelaySec: z.number().min(0).default(300),
  on: z.array(z.string()).default(["agent:error_during_execution", "adapter"]),
})

export const TriggerNode = Base.extend({
  type: z.literal("trigger"),
  source: z.enum(["manual", "cron", "adapter"]),
  cron: z.string().optional(),
  adapter: z.string().optional(),
  event: z.string().optional(),
  // Strings like store args, so the canvas edits them as text; the adapter's trigger schema parses them at watch time.
  config: z.record(z.string(), z.string()).default({}),
})

export const AgentNode = Base.extend({
  type: z.literal("agent"),
  prompt: z.string(),
  skills: z.array(z.string()).default([]),
  tools: z.array(z.string()).default(["Read", "Edit", "Bash", "Skill"]),
  model: z.string().optional(),
  output: JsonSchema,
  maxTurns: z.number().int().positive().default(60),
  budgetUsd: z.number().positive().default(2),
  session: z.enum(["fresh", "resume"]).default("fresh"),
  retry: Retry.optional(),
})

export const ScriptNode = Base.extend({
  type: z.literal("script"),
  cmd: z.array(z.string()).min(1),
  timeoutSec: z.number().int().positive().default(600),
  retry: Retry.optional(),
})

export const GateNode = Base.extend({
  type: z.literal("gate"),
  cmd: z.array(z.string()).min(1),
  timeoutSec: z.number().int().positive().default(1800),
  retry: Retry.optional(),
})

export const DecisionNode = Base.extend({
  type: z.literal("decision"),
  mode: z.enum(["expr", "judge"]),
  expr: z.string().optional(),
  rubric: z.string().optional(),
})

export const StoreNode = Base.extend({
  type: z.literal("store"),
  adapter: z.string(),
  op: z.string(),
  args: z.record(z.string(), z.string()).default({}),
  retry: Retry.optional(),
})

// Where a human node asks: a channel type an adapter provides, or the built-in "ui", with config strings that may hold {{...}} templates.
export const HumanChannel = z.object({ type: z.string().min(1) }).catchall(z.string())

export const HumanNode = Base.extend({
  type: z.literal("human"),
  channels: z.array(HumanChannel).min(1).superRefine((channels, ctx) => {
    channels.forEach((c, i) => {
      if (channels.findIndex(o => o.type === c.type) < i) ctx.addIssue({ code: "custom", path: [i, "type"], message: `channel type "${c.type}" is listed twice` })
    })
  }),
  question: z.string(),
  timeoutMin: z.number().positive(),
})

export const SubflowNode = Base.extend({
  type: z.literal("subflow"),
  flow: z.string(),
  each: z.string().optional(),
})

export const Node = z.discriminatedUnion("type", [
  TriggerNode, AgentNode, ScriptNode, GateNode, DecisionNode, StoreNode, HumanNode, SubflowNode,
])

// A Flow from before human nodes took several channels named one in `channel`; it reads as a list of that one.
export function upgradeNode(input: unknown): unknown {
  if (typeof input !== "object" || input === null) return input
  const { channel, ...rest } = input as Record<string, unknown>
  if ((rest as { type?: unknown }).type !== "human" || channel === undefined || "channels" in rest) return input

  return { ...rest, channels: [{ type: channel }] }
}

// `when` is JSONata, evaluated against the run context plus `output`: the source node's output, or { reason, kind } on a failure or timeout edge.
// `on` is left out for "success", so existing Flows keep their shape. Only human nodes have "timeout" edges.
export const Edge = z.object({
  id: Id,
  from: z.string(),
  to: z.string(),
  on: z.enum(["success", "failure", "timeout"]).optional(),
  when: z.string().optional(),
  maxTraversals: z.number().int().positive().optional(),
  label: z.string().optional(),
  // Canvas-only bend points; the engine ignores them.
  points: z.array(z.object({ x: z.number(), y: z.number() })).optional(),
})

// `guard`: regexes a Bash command may not match. `protect`: globs, relative to the workspace, that agents may not change.
export const Policy = z.object({
  budgetUsd: z.number().positive(),
  guard: z.array(z.string()).default([]),
  protect: z.array(z.string()).default([]),
})

// Where a run's nodes work: the folder fl0 runs in, or a git worktree of its own on a branch named from the trigger.
export const Workspace = z.discriminatedUnion("type", [
  z.object({ type: z.literal("shared") }),
  z.object({ type: z.literal("worktree"), branch: z.string().min(1) }),
])

export const Flow = z.object({
  id: Id,
  name: z.string(),
  version: z.number().int().nonnegative(),
  policy: Policy,
  workspace: Workspace.default({ type: "shared" }),
  nodes: z.array(z.preprocess(upgradeNode, Node)).min(1),
  edges: z.array(Edge),
})

export type Flow = z.infer<typeof Flow>
export type FlowNode = z.infer<typeof Node>
export type FlowEdge = z.infer<typeof Edge>
export type RetryPolicy = z.infer<typeof Retry>
export type HumanChannel = z.infer<typeof HumanChannel>
export type FlowWorkspace = z.infer<typeof Workspace>
export type NodeType = FlowNode["type"]
export const NODE_TYPES = Node.options.map(o => o.shape.type.value) as NodeType[]

// The reserved source of the one failure edge a run takes when it is stopped (its budget spent or a loop used up) or a node fails uncaught.
export const RUN_SOURCE = "run"

export const isFailure = (edge: Pick<FlowEdge, "on">): boolean => edge.on === "failure"

export const isTimeout = (edge: Pick<FlowEdge, "on">): boolean => edge.on === "timeout"

export const isSuccess = (edge: Pick<FlowEdge, "on">): boolean => !isFailure(edge) && !isTimeout(edge)
