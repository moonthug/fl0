import { z } from "zod"

// One rule for every id, so an issue path such as edges.<id>.when splits on dots cleanly and a number in it is always an array index.
export const Id = z.string().regex(/^[a-z][a-z0-9-]*$/, "must be lowercase letters, digits and dashes, starting with a letter")

// A field's help: its description, one short line each, and examples, the first of which an empty input shows as its placeholder.
export const fieldHelp = (lines: string[], examples?: unknown[]) => ({ description: lines.join("\n"), ...(examples && { examples }) })

const Base = z.object({
  id: Id.meta(fieldHelp([
    "The node's id, unique in the Flow: lowercase letters, digits and dashes, starting with a letter.",
    "Templates read its output as `{{nodes.build.output.summary}}`.",
    "JSONata reads it as `nodes.build.output`; an id with a dash needs backticks there: ``nodes.`run-tests`.output``.",
  ], ["build"])),
  label: z.string().meta(fieldHelp([
    "The name shown on the node's card on the canvas.",
    "Plain text: it isn't templated, and the engine ignores it.",
  ], ["Build the change"])),
  x: z.number().meta(fieldHelp(["Where the node sits on the canvas, across, in pixels. The engine ignores it."], [240])),
  y: z.number().meta(fieldHelp(["Where the node sits on the canvas, down, in pixels. The engine ignores it."], [120])),
  join: z.enum(["any", "all"]).default("any").meta(fieldHelp([
    "When a node with several incoming edges starts.",
    "`any` (the default): as soon as one of them is taken, as where a rework loop comes back to `build`.",
    "`all`: only once every one has been, to wait for branches that run side by side.",
  ])),
})

const JsonSchema = z.record(z.string(), z.unknown())

// Retries a failed node whose cause is in `on`, before any failure edge: the delay before retry n is min(intervalSec * backoffRate^(n-1), maxDelaySec).
// maxAttempts counts the first attempt too, so 1 means no retry.
export const Retry = z.object({
  maxAttempts: z.number().int().min(1).meta(fieldHelp([
    "How many times the node is tried in all, the first attempt included.",
    "`1` means no retry; `3` means the first try and up to two more.",
  ], [3])),
  intervalSec: z.number().min(0).default(5).meta(fieldHelp([
    "Seconds to wait before the first retry. Defaults to `5`.",
    "Raise it for a service that needs time to recover, such as a rate-limited API.",
  ], [5])),
  backoffRate: z.number().min(1).default(2).meta(fieldHelp([
    "What each wait is multiplied by for the next retry, at least `1`. Defaults to `2`.",
    "With an interval of `10`: waits of 10, 20, 40… seconds. `1` keeps every wait the same.",
  ], [2])),
  maxDelaySec: z.number().min(0).default(300).meta(fieldHelp([
    "The longest wait between two attempts, in seconds, however far the backoff has grown. Defaults to `300`.",
    "The wait before retry n is `min(intervalSec × backoffRate^(n-1), maxDelaySec)`.",
  ], [300])),
  on: z.array(z.string()).default(["agent:error_during_execution", "adapter"]).meta(fieldHelp([
    "The failure causes that are retried; any other failure goes straight to the run's error port.",
    "An agent fails with `agent:error_during_execution`, `agent:error_max_turns` or `agent:error_max_budget_usd`, a script or gate with `script` (a non-zero exit or its timeout), a store with `adapter`.",
    "Defaults to `agent:error_during_execution` and `adapter`.",
  ])),
})

const retry = Retry.optional().meta(fieldHelp([
  "Tries the node again when it fails with one of the listed causes, before the run's error port takes over.",
  "Left out, a failure isn't retried. A flaky API call is a typical case: 3 attempts on `adapter`, 10 seconds apart.",
]))

export const TriggerNode = Base.extend({
  type: z.literal("trigger"),
  source: z.enum(["manual", "cron", "adapter"]).meta(fieldHelp([
    "What starts a run.",
    "`manual`: someone starts it, from the canvas or `fl0 run`.",
    "`cron`: a schedule, such as every 15 minutes.",
    "`adapter`: an event an outside system reports, such as a ticket made ready or a PR approved.",
  ])),
  cron: z.string().optional().meta(fieldHelp([
    "For a cron trigger, the schedule as a cron expression in the server's local time: minute, hour, day of month, month, day of week.",
    "`0 12 * * *`: noon every day.",
    "`*/15 * * * *`: every 15 minutes.",
    "`0 9 * * 1-5`: 9:00 on weekdays.",
  ], ["0 12 * * *"])),
  adapter: z.string().optional().meta(fieldHelp([
    "For an adapter trigger, the adapter to watch, such as `github`, `itsaplan` or `rocketchat`.",
  ], ["itsaplan"])),
  event: z.string().optional().meta(fieldHelp([
    "For an adapter trigger, which of the adapter's events starts a run, such as `issue.queue` or `pr.review`.",
    "Every node reads the event's payload as `{{trigger.…}}`, such as `{{trigger.issue.key}}`.",
  ], ["issue.queue"])),
  // Strings like store args, so the canvas edits them as text; the adapter's trigger schema parses them at watch time.
  config: z.record(z.string(), z.string()).default({}).meta(fieldHelp([
    "Settings for the adapter's event, such as the project or repo to watch, each given as text.",
    "Not templated: they are read once, when the server starts watching.",
    "`project` = `PROJ`, `delegate` = `build-bot`",
  ], [{ project: "PROJ" }])),
})

export const AgentNode = Base.extend({
  type: z.literal("agent"),
  prompt: z.string().meta(fieldHelp([
    "What the agent is asked to do, filled in from `{{…}}` templates when the node starts.",
    "",
    "`Build ticket {{trigger.issue.key}}: {{trigger.issue.title}}, test first.`",
    "`Fix what the review found: {{nodes.review.output.findings}}`",
  ], ["Build ticket {{trigger.issue.key}}: {{trigger.issue.title}}, test first."])),
  skills: z.array(z.string()).default([]).meta(fieldHelp([
    "Skills the agent loads, by name, looked for in the worked repo's `.claude/skills` first, then fl0's Skill library.",
    "The node fails if one isn't found. Defaults to none. A name such as `tdd` pins the skill of that name.",
  ])),
  tools: z.array(z.string()).default(["Read", "Edit", "Bash", "Skill"]).meta(fieldHelp([
    "The Claude Code tools the agent may use. Defaults to `Read`, `Edit`, `Bash` and `Skill`.",
    "A reviewer that only reads: `Read`, `Glob`, `Grep`. An MCP tool goes by its full name, such as `mcp__server__tool`.",
  ])),
  model: z.string().optional().meta(fieldHelp([
    "The Claude model the agent runs on, such as `claude-sonnet-5-5`. Left out, the default model is used.",
    "Takes `{{…}}` templates, so an earlier node can pick it: `{{nodes.pick-model.output.stdout}}`. A model that renders empty falls back to the default.",
  ], ["{{nodes.pick-model.output.stdout}}"])),
  output: JsonSchema.meta(fieldHelp([
    "A JSON Schema for what the agent must return. Its answer is checked against it and becomes the node's output.",
    "With a `summary` property, later nodes read `{{nodes.build.output.summary}}`, and an edge's `when` reads `output.summary`.",
  ], [{ type: "object", properties: { summary: { type: "string" }, approved: { type: "boolean" } }, required: ["summary", "approved"] }])),
  maxTurns: z.number().int().positive().default(60).meta(fieldHelp([
    "The most turns the agent may take before it is stopped, failing with `agent:error_max_turns`. Defaults to `60`.",
    "A quick check may need `10`; a large build `120`.",
  ], [60])),
  budgetUsd: z.number().positive().default(2).meta(fieldHelp([
    "The most this agent may spend, in US dollars, capped by what is left of the run's budget. Defaults to `2`.",
    "Spending it all fails the node with `agent:error_max_budget_usd`.",
  ], [2])),
  session: z.enum(["fresh", "resume"]).default("fresh").meta(fieldHelp([
    "`fresh` (the default): a new conversation each time the node runs.",
    "`resume`: carries on this node's last conversation in the run, as for a build step that a failed gate or review sends work back to.",
  ])),
  retry,
})

export const ScriptNode = Base.extend({
  type: z.literal("script"),
  cmd: z.array(z.string()).min(1).meta(fieldHelp([
    "The command to run in the run's workspace: the program, then one argument per box. Each part takes `{{…}}` templates.",
    "It runs without a shell, so a value from a template stays one argument. For pipes, `&&` or `$VARS`, run `sh` with `-c` and a script; the boxes after the script are its `$0`, `$1`…:",
    "",
    "`sh`",
    "`-c`",
    "`grep -c \"$1\" CHANGELOG.md`",
    "`count`",
    "`{{trigger.issue.key}}`",
  ], [["make", "test"]])),
  timeoutSec: z.number().int().positive().default(600).meta(fieldHelp([
    "Seconds the command may run before it is stopped. Defaults to `600`.",
    "A non-zero exit, or running out of time, fails the node with cause `script`.",
    "Its output is `{ exitCode, stdout, durationMs }`; `stdout` holds the tail of stdout and stderr together, as `{{nodes.<id>.output.stdout}}`.",
  ], [600])),
  retry,
})

export const GateNode = Base.extend({
  type: z.literal("gate"),
  cmd: z.array(z.string()).min(1).meta(fieldHelp([
    "The command to run in the run's workspace: the program, then one argument per box. Each part takes `{{…}}` templates.",
    "It runs without a shell, so a value from a template stays one argument. For pipes, `&&` or `$VARS`, run `sh` with `-c` and a script; the boxes after the script are its `$0`, `$1`…:",
    "",
    "`sh`",
    "`-c`",
    "`grep -c \"$1\" CHANGELOG.md`",
    "`count`",
    "`{{trigger.issue.key}}`",
  ], [["sh", "-c", "npm test && npm run lint"]])),
  timeoutSec: z.number().int().positive().default(1800).meta(fieldHelp([
    "Seconds the command may run before it is stopped. Defaults to `1800`.",
    "Exit code `0` leaves on the pass port; any other, a timeout included, on fail. A gate never fails its node.",
    "Its output is `{ exitCode, stdout, durationMs }`, so a fail edge can pass `{{nodes.<id>.output.stdout}}` back to an agent.",
  ], [1800])),
  retry,
})

export const DecisionNode = Base.extend({
  type: z.literal("decision"),
  mode: z.enum(["expr", "judge"]).meta(fieldHelp([
    "How the decision is made.",
    "`expr`: evaluates a JSONata expression.",
    "`judge`: would have an agent weigh a rubric, but no executor runs judge decisions yet, so the node fails.",
  ])),
  expr: z.string().optional().meta(fieldHelp([
    "For expr mode, a JSONata expression over the run: `trigger`, `nodes.<id>.output`, `edges.<id>.traversals` and `run`. JSONata, not `{{…}}` templates.",
    "A truthy result leaves on yes, anything else on no. The result is the node's output too.",
    "",
    "`nodes.review.output.approved`",
    "`$count(nodes.list.output.issues) > 0`",
    "`trigger.state = \"APPROVED\"`",
  ], ["nodes.review.output.approved"])),
  rubric: z.string().optional().meta(fieldHelp([
    "For judge mode, what the judge would weigh to answer yes or no. Judge decisions don't run yet.",
  ], ["Does the change do what the ticket asks, and nothing more?"])),
})

export const StoreNode = Base.extend({
  type: z.literal("store"),
  adapter: z.string().meta(fieldHelp([
    "The adapter whose operation this node runs, such as `github`, `itsaplan` or `rocketchat`.",
  ], ["github"])),
  op: z.string().meta(fieldHelp([
    "Which of the adapter's operations to run, such as `openPullRequest` or `moveIssue`.",
    "Its result is the node's output: after `openPullRequest`, `{{nodes.pr.output.url}}`.",
    "A failure has cause `adapter`, for a retry to match.",
  ], ["openPullRequest"])),
  args: z.record(z.string(), z.string()).default({}).meta(fieldHelp([
    "The operation's inputs, each given as text that takes `{{…}}` templates; the adapter checks and converts them when the node runs.",
    "`key` = `{{trigger.issue.key}}`, `column` = `In Progress`",
  ], [{ key: "{{trigger.issue.key}}" }])),
  retry,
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
  }).meta(fieldHelp([
    "Where the question is asked: the canvas (`ui`), a Rocket.Chat room, a ticket, or several at once.",
    "The first answer on any of them counts. Their settings take `{{…}}` templates, such as a room `#builds` or a ticket `{{trigger.issue.key}}`.",
  ])),
  question: z.string().meta(fieldHelp([
    "What the person is asked, filled in from `{{…}}` templates.",
    "Their answer is the node's output: `{{nodes.ask.output.answer}}`, and who gave it `{{nodes.ask.output.by}}`.",
  ], ["Can {{trigger.issue.key}} ship as it is? {{nodes.review.output.summary}}"])),
  options: HumanOptions.optional().meta(fieldHelp([
    "How the question may be answered. Left out, any text answers it. Choices and field labels take `{{…}}` templates.",
    "",
    "`{ \"kind\": \"choice\", \"choices\": [\"yes\", \"no\"] }`",
    "`{ \"kind\": \"form\", \"fields\": [{ \"name\": \"reason\", \"label\": \"Why?\" }] }`",
  ], [{ kind: "choice", choices: ["yes", "no"] }])),
  timeoutMin: z.number().positive().meta(fieldHelp([
    "Minutes to wait for an answer, after which the node leaves on its timeout port, or fails with cause `timeout` if no edge leaves there.",
    "`30` for a quick check; `1440` is a day, `4320` three days.",
  ], [1440])),
})

export const SubflowNode = Base.extend({
  type: z.literal("subflow"),
  flow: z.string().meta(fieldHelp([
    "The id of the Flow this node runs, such as `run-checks`.",
    "No executor runs subflow nodes yet, so a run that reaches one fails.",
  ], ["run-checks"])),
  each: z.string().optional().meta(fieldHelp([
    "A list to run the Flow once for each item of, such as `nodes.list.output.issues`. Subflow nodes don't run yet.",
  ], ["nodes.list.output.issues"])),
})

// Closes its branch with an outcome; a run finishes failed if any End it reached failed. `reason` may hold {{...}} templates.
export const EndNode = Base.extend({
  type: z.literal("end"),
  outcome: z.enum(["succeeded", "failed"]).default("succeeded").meta(fieldHelp([
    "How this branch of the run ends: `succeeded` (the default) or `failed`.",
    "A run finishes failed if any End it reached failed.",
  ])),
  reason: z.string().optional().meta(fieldHelp([
    "Why the branch ended this way, recorded on the run and filled in from `{{…}}` templates.",
    "",
    "`no reviewer answered within a day`",
    "`{{run.failure.reason}}`",
  ], ["{{nodes.tests.output.stdout}}"])),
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
  id: Id.meta(fieldHelp([
    "The edge's id, unique in the Flow: lowercase letters, digits and dashes, starting with a letter.",
    "A `when` reads how often it was taken as ``edges.`retry-build`.traversals``; backticks, since JSONata reads a dash as minus.",
  ], ["retry-build"])),
  from: z.string().meta(fieldHelp([
    "The id of the node the edge leaves, or `run` for the run's error edge.",
  ])),
  to: z.string().meta(fieldHelp(["The id of the node the edge leads to."])),
  port: z.string().optional().meta(fieldHelp([
    "Which of its source's ways out the edge leaves on, set by the handle it was drawn from: a gate's `pass` or `fail`, a decision's `yes` or `no`, a human node's `answered` or `timeout`, or `out`.",
    "To move it, draw the edge again from the other handle.",
  ])),
  // Kept only on a node's old failure edge, so validation can refuse it by name: no node has an error port.
  on: z.literal("failure").optional(),
  // Saved, so a guessed port stays warned of until someone sets it by hand.
  guessed: z.boolean().optional(),
  when: z.string().optional().meta(fieldHelp([
    "An extra condition: a JSONata expression over the run plus `output`, the source node's output. The edge is taken only when it is truthy.",
    "JSONata, not `{{…}}` templates. Left out, the edge is always taken from its port.",
    "",
    "`output.approved = true`",
    "``output.approved = false and edges.`retry-build`.traversals < 2``",
    "`$contains(output.stdout, \"conflicts\")`",
  ], ["output.approved = true"])),
  maxTraversals: z.number().int().positive().optional().meta(fieldHelp([
    "The most times a run may take this edge, such as a rework loop's limit. Left out, there is no limit.",
    "Needing it once more stops the run as stuck, taking its error edge if it has one.",
    "A loop needs one edge with a limit; `3` lets a failed gate send work back three times.",
  ], [3])),
  label: z.string().optional().meta(fieldHelp(["Text shown on the edge on the canvas. The engine ignores it."], ["changes asked"])),
  // Canvas-only bend points; the engine ignores them.
  points: z.array(z.object({ x: z.number(), y: z.number() })).optional(),
})

// `guard`: regexes a Bash command may not match. `protect`: globs, relative to the workspace, that agents may not change.
export const Policy = z.object({
  budgetUsd: z.number().positive().meta(fieldHelp([
    "The most a run may spend in all, in US dollars. Once it is spent the run stops, taking its error edge if it has one.",
    "Each agent's own budget is capped by what is left of this.",
  ], [5])),
  // A node that spends money isn't started with less than this (or its own budget, if lower) left: a turn or two can't finish its work.
  minNodeUsd: z.number().nonnegative().default(1).meta(fieldHelp([
    "An agent isn't started with less than this left of the run's budget, in US dollars (or its own budget, if lower). Defaults to `1`.",
  ], [1])),
  // Held back from what a node is offered, since the SDK's cap can overshoot by a turn; unset is 10% of budgetUsd.
  reserveUsd: z.number().nonnegative().optional().meta(fieldHelp([
    "Dollars held back from what each agent is offered, since an agent can overspend its cap by a turn.",
    "Must be less than the budget; left out, it is 10% of it.",
  ], [0.5])),
  // Counted by the watcher, over the Runs its triggers start; a Run waiting on a person doesn't count.
  // Each agent Node starts a Claude Code process, so a wide fan-out is held to this many at a time.
  maxAgents: z.number().int().positive().default(2).meta(fieldHelp([
    "The most agent nodes a run has going at once, since each starts a Claude Code process. Defaults to `2`.",
    "Further ones wait for a slot, in the Flow's order. Other nodes that are ready all run side by side.",
  ], [2])),
  maxRuns: z.number().int().positive().optional().meta(fieldHelp([
    "The most runs of this Flow its triggers may have going at once. Further ones wait their turn, oldest first.",
    "Left out, there is no limit. A run started by hand isn't counted or held back.",
  ], [2])),
  guard: z.array(z.string()).default([]).meta(fieldHelp([
    "Regular expressions that a Bash command an agent runs may never match, anywhere in the command. Defaults to none.",
    "`git push\\b.*\\bmain\\b`: no push to main.",
    "`--force`, `gh pr merge`, `gh release`",
  ], ["git push\\b.*\\bmain\\b", "--force", "gh pr merge"])),
  protect: z.array(z.string()).default([]).meta(fieldHelp([
    "Glob patterns, relative to the workspace, for files agents may never change. Defaults to none.",
    "A Bash command that names the part before the first wildcard is refused too.",
    "`.github/**`, `flows/**`, `package-lock.json`",
  ], ["flows/**", ".github/**"])),
}).superRefine((p, ctx) => {
  // A reserve of the whole budget would keep every agent from starting, so say so at validate time, not on the first run.
  if (p.reserveUsd !== undefined && p.reserveUsd >= p.budgetUsd) {
    ctx.addIssue({ code: "custom", path: ["reserveUsd"], message: `reserveUsd ($${p.reserveUsd}) must be less than budgetUsd ($${p.budgetUsd})` })
  }
})

// Where a run's nodes work: the folder fl0 runs in, or a git worktree of its own on a branch named from the trigger.
export const Workspace = z.discriminatedUnion("type", [
  z.object({ type: z.literal("shared") }),
  z.object({ type: z.literal("worktree"), branch: z.string().min(1).meta(fieldHelp([
    "The branch the run's own git worktree is made on; nodes read it as `{{run.branch}}`.",
    "Takes `{{trigger.…}}` and `{{run.id}}` templates only, as it is named before any node runs.",
    "`run/{{trigger.issue.key}}`, `run/review-{{trigger.number}}`, `run/{{run.id}}` (the default)",
  ], ["run/{{trigger.issue.key}}"])) }),
])

export const NO_ERROR_PORT = "a node has no error port; give it a retry policy, or handle failures on the run's error port"

// A Flow's fields before edges are upgraded and refined, for forms that read the shape.
export const FlowFields = z.object({
  id: Id.meta(fieldHelp([
    "The Flow's id, used in file names and links: lowercase letters, digits and dashes, starting with a letter.",
    "A saved Flow keeps its id.",
  ], ["ticket-to-pr"])),
  name: z.string().meta(fieldHelp(["The Flow's name, as people see it in lists and on the canvas."], ["Ticket to PR"])),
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
