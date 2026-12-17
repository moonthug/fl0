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

const Choices = z.array(z.string().min(1)).min(1).superRefine((choices, ctx) => {
  choices.forEach((c, i) => {
    if (choices.indexOf(c) < i) ctx.addIssue({ code: "custom", path: [i], message: `choice "${c}" is listed twice` })
  })
})

// How a human node may be answered: one of some choices, or a form whose fields are each text or one of some choices; left out, free text.
export const HumanOptions = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("choice"), choices: Choices }),
  z.object({
    kind: z.literal("form"),
    fields: z.array(z.object({ name: z.string().min(1), label: z.string(), choices: Choices.optional() })).min(1).superRefine((fields, ctx) => {
      fields.forEach((f, i) => {
        if (fields.findIndex(o => o.name === f.name) < i) ctx.addIssue({ code: "custom", path: [i, "name"], message: `field "${f.name}" is listed twice` })
      })
    }),
  }),
])
export type HumanOptions = z.infer<typeof HumanOptions>

// A string for free text or a choice; a form gives its values by field name.
export type HumanAnswer = string | Record<string, string>

export const HumanNode = Base.extend({
  type: z.literal("human"),
  channels: z.array(HumanChannel).min(1).superRefine((channels, ctx) => {
    channels.forEach((c, i) => {
      if (channels.findIndex(o => o.type === c.type) < i) ctx.addIssue({ code: "custom", path: [i, "type"], message: `channel type "${c.type}" is listed twice` })
    })
  }),
  question: z.string(),
  options: HumanOptions.optional(),
  timeoutMin: z.number().positive(),
})

export const SubflowNode = Base.extend({
  type: z.literal("subflow"),
  flow: z.string(),
  each: z.string().optional(),
})

// Closes its branch with an outcome; a run finishes failed if any End it reached failed. `reason` may hold {{...}} templates.
export const EndNode = Base.extend({
  type: z.literal("end"),
  outcome: z.enum(["succeeded", "failed"]).default("succeeded"),
  reason: z.string().optional(),
})

export const Node = z.discriminatedUnion("type", [
  TriggerNode, AgentNode, ScriptNode, GateNode, DecisionNode, StoreNode, HumanNode, SubflowNode, EndNode,
])

// A Flow from before human nodes took several channels named one in `channel`; it reads as a list of that one.
export function upgradeNode(input: unknown): unknown {
  if (typeof input !== "object" || input === null) return input
  const { channel, ...rest } = input as Record<string, unknown>
  if ((rest as { type?: unknown }).type !== "human" || channel === undefined || "channels" in rest) return input

  return { ...rest, channels: [{ type: channel }] }
}

// `when` is JSONata, evaluated against the run context plus `output`: the source node's output, or { reason, kind } on the run's error edge.
// `edges.<id>.traversals` counts how often each edge was taken, so a loop can branch off before its maxTraversals fails the run.
// `port` is the one the edge leaves from; parsing fills it in for a Flow saved before ports.
export const Edge = z.object({
  id: Id,
  from: z.string(),
  to: z.string(),
  port: z.string().optional(),
  // Kept only on a node's old failure edge, so validation can refuse it by name: no node has an error port.
  on: z.literal("failure").optional(),
  // Saved, so a guessed port stays warned of until someone sets it by hand.
  guessed: z.boolean().optional(),
  when: z.string().optional(),
  maxTraversals: z.number().int().positive().optional(),
  label: z.string().optional(),
  // Canvas-only bend points; the engine ignores them.
  points: z.array(z.object({ x: z.number(), y: z.number() })).optional(),
})

// `guard`: regexes a Bash command may not match. `protect`: globs, relative to the workspace, that agents may not change.
export const Policy = z.object({
  budgetUsd: z.number().positive(),
  // A node that spends money isn't started with less than this (or its own budget, if lower) left: a turn or two can't finish its work.
  minNodeUsd: z.number().nonnegative().default(1),
  // Held back from what a node is offered, since the SDK's cap can overshoot by a turn; unset is 10% of budgetUsd.
  reserveUsd: z.number().nonnegative().optional(),
  guard: z.array(z.string()).default([]),
  protect: z.array(z.string()).default([]),
}).superRefine((p, ctx) => {
  // A reserve of the whole budget would keep every agent from starting, so say so at validate time, not on the first run.
  if (p.reserveUsd !== undefined && p.reserveUsd >= p.budgetUsd) {
    ctx.addIssue({ code: "custom", path: ["reserveUsd"], message: `reserveUsd ($${p.reserveUsd}) must be less than budgetUsd ($${p.budgetUsd})` })
  }
})

// Where a run's nodes work: the folder fl0 runs in, or a git worktree of its own on a branch named from the trigger.
export const Workspace = z.discriminatedUnion("type", [
  z.object({ type: z.literal("shared") }),
  z.object({ type: z.literal("worktree"), branch: z.string().min(1) }),
])

export const NO_ERROR_PORT = "a node has no error port; give it a retry policy, or handle failures on the run's error port"

// A Flow's fields before edges are upgraded and refined, for forms that read the shape.
export const FlowFields = z.object({
  id: Id,
  name: z.string(),
  version: z.number().int().nonnegative(),
  policy: Policy,
  workspace: Workspace.default({ type: "shared" }),
  nodes: z.array(z.preprocess(upgradeNode, Node)).min(1),
  edges: z.array(Edge),
})

export const Flow = z.preprocess(upgradeEdges, FlowFields.superRefine(({ edges }, ctx) => {
  for (const edge of edges) {
    if (edge.on === "failure") ctx.addIssue({ code: "custom", path: ["edges", edge.id, "on"], message: NO_ERROR_PORT })
  }
}))

export type Flow = z.infer<typeof Flow>
export type FlowNode = z.infer<typeof Node>
export type FlowEdge = z.infer<typeof Edge>
export type RetryPolicy = z.infer<typeof Retry>
export type HumanChannel = z.infer<typeof HumanChannel>
export type FlowWorkspace = z.infer<typeof Workspace>
export type NodeType = FlowNode["type"]
export const NODE_TYPES = Node.options.map(o => o.shape.type.value) as NodeType[]

// The reserved source of the run's error edge, which a run takes when it is stopped (its budget spent or a loop used up) or a node fails after its retries.
export const RUN_SOURCE = "run"

export type PortKind = "out" | "branch" | "timeout"
export type Port = { id: string; kind: PortKind; label: string }

const out: Port = { id: "out", kind: "out", label: "out" }

// Each node type's out ports, the first its default. No node type has an error port: a failed node retries, then the run's error port takes over.
export const PORTS: Record<NodeType, readonly Port[]> = {
  trigger: [out],
  agent: [out],
  script: [out],
  store: [out],
  subflow: [out],
  gate: [{ id: "pass", kind: "branch", label: "pass" }, { id: "fail", kind: "branch", label: "fail" }],
  // In expr mode, yes when the output is truthy in JSONata's $boolean sense, else no; in judge mode, whichever the model chose.
  decision: [{ id: "yes", kind: "branch", label: "yes" }, { id: "no", kind: "branch", label: "no" }],
  human: [{ id: "answered", kind: "out", label: "answered" }, { id: "timeout", kind: "timeout", label: "timeout" }],
  // An End closes its branch, so it has no way out.
  end: [],
}

// The run's one way out, so its kind is out; the id says it is for errors.
export const RUN_PORTS: readonly Port[] = [{ id: "error", kind: "out", label: "error" }]

export function portsOf(type: NodeType | typeof RUN_SOURCE): readonly Port[] {
  return type === RUN_SOURCE ? RUN_PORTS : PORTS[type]
}

// An edge's port, with its source's default filled in; undefined when the source is unknown or has no ports.
export function portOf(edge: Pick<FlowEdge, "from" | "port">, flow: Pick<Flow, "nodes">): string | undefined {
  if (edge.port !== undefined) return edge.port
  if (edge.from === RUN_SOURCE) return RUN_PORTS[0]!.id
  const node = flow.nodes.find(n => n.id === edge.from)

  return node && PORTS[node.type][0]?.id
}

// The ways a decision's `when` tests for false; spacing may vary only where JSONata allows it.
export const NO_WHEN = /^\s*(?:output\s*=\s*false|not\s+output|\$not\s*\(\s*output\s*\))\s*$/
// The upgrade also reads `output != true` as no, the complement of the yes test, so fl0-pr-merge's go-no isn't a guess.
const UPGRADE_NO_WHEN = /^\s*output\s*!=\s*true\s*$/
const YES_WHEN = /^\s*output\s*=\s*true\s*$/
const PASS_WHEN = /^\s*output\.exitCode\s*=\s*0\s*$/
const FAIL_WHEN = /^\s*output\.exitCode\s*!=\s*0\s*$/

// A decision's no edge: on its no port or, with none, a `when` that tests for false or, with neither, labelled "no".
export function isNoEdge(edge: Pick<FlowEdge, "when" | "label" | "port">): boolean {
  if (edge.port !== undefined) return edge.port === "no"
  if (edge.when !== undefined) return NO_WHEN.test(edge.when)

  return edge.label?.trim().toLowerCase() === "no"
}

type RawEdge = Record<string, unknown> & { from?: unknown; on?: unknown; when?: unknown; port?: unknown }

// A Flow from before ports said what an edge leaves on with `on` and its `when`; this names the port.
// The engine follows ports, so a `when` that only restates the port is dropped; any other `when` is kept as an extra condition.
export function upgradeEdges(input: unknown): unknown {
  if (typeof input !== "object" || input === null) return input
  const { nodes, edges } = input as { nodes?: unknown; edges?: unknown }
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return input
  const types = new Map(nodes.map(n => [(n as { id?: unknown })?.id, (n as { type?: unknown })?.type]))

  return { ...input, edges: edges.map(e => dropRedundantWhen(upgradeEdge(e, types.get((e as RawEdge)?.from)), types.get((e as RawEdge)?.from))) }
}

// The `when` each port of a decision or gate takes as given; `output != true` isn't here, as it is not $boolean's false.
const REDUNDANT_WHEN: Partial<Record<NodeType, Record<string, RegExp>>> = {
  decision: { yes: YES_WHEN, no: NO_WHEN },
  gate: { pass: PASS_WHEN, fail: FAIL_WHEN },
}

function dropRedundantWhen(input: unknown, type: unknown): unknown {
  if (typeof input !== "object" || input === null) return input
  const { when, ...rest } = input as RawEdge
  const test = typeof rest.port === "string" ? REDUNDANT_WHEN[type as NodeType]?.[rest.port] : undefined

  return typeof when === "string" && test?.test(when) ? rest : input
}

const OLD_ON: Record<string, string> = { timeout: "timeout", error: "failure" }

function upgradeEdge(input: unknown, type: unknown): unknown {
  if (typeof input !== "object" || input === null) return input
  const edge = input as RawEdge
  const { on, ...rest } = edge
  // An old `on` that says what the port does is dropped; one that disagrees is left for the schema to refuse.
  if (edge.port !== undefined) return on === undefined || on === "success" || (typeof edge.port === "string" && on === OLD_ON[edge.port]) ? rest : input
  const when = typeof edge.when === "string" ? edge.when : undefined

  // A node's failure edge is left for validation to refuse.
  if (on === "failure" && edge.from !== RUN_SOURCE) return input
  if (on === "failure") return { ...rest, port: "error" }
  if (on === "timeout") return { ...rest, port: "timeout" }
  if (type === "decision") {
    if (when === undefined || YES_WHEN.test(when)) return { ...rest, port: "yes" }
    if (NO_WHEN.test(when) || UPGRADE_NO_WHEN.test(when)) return { ...rest, port: "no" }

    return { ...rest, port: "yes", guessed: true }
  }
  // A gate edge with no `when` is taken on pass and fail alike today, so it stays on the default port unmarked.
  if (type === "gate" && when !== undefined) {
    if (PASS_WHEN.test(when)) return { ...rest, port: "pass" }
    if (FAIL_WHEN.test(when)) return { ...rest, port: "fail" }

    return { ...rest, port: "pass", guessed: true }
  }
  if (edge.from === RUN_SOURCE) return { ...rest, port: RUN_PORTS[0]!.id }
  // An unknown source has no ports to choose from; validation names it.
  if (typeof type !== "string" || !(type in PORTS)) return rest
  const port = PORTS[type as NodeType][0]?.id

  // An edge out of an End has no port to take; validation refuses it.
  return port === undefined ? rest : { ...rest, port }
}

// An edge as stored in a version that no longer parses keeps its old `on` and has no port, so the checks read that too.
type EdgeKind = Pick<FlowEdge, "from" | "port"> & { on?: string }

// The run's error edge, or an old failure edge; a run edge with no port is on error, its only one.
export const isFailure = (edge: EdgeKind): boolean =>
  edge.port === undefined ? edge.from === RUN_SOURCE || edge.on === "failure" : edge.port === "error"
