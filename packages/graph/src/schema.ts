import { z } from "zod"
import { SHELLS } from "./script-argv.ts"
import { migrateFlow } from "./migrations.ts"
import { PROVIDER_IDS } from "./providers.ts"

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
    "An agent fails with `agent:error_during_execution`, `agent:error_max_turns` or `agent:error_max_budget_usd`, a script or gate with `script` (a non-zero exit or its timeout), a store with `adapter`, or `adapter:refused` when the op says retrying can't help, which is not retried.",
    "Defaults to `agent:error_during_execution` and `adapter`.",
  ])),
})

const retry = Retry.optional().meta(fieldHelp([
  "Tries the node again when it fails with one of the listed causes, before the run's error port takes over.",
  "Left out, a failure isn't retried. A flaky API call is a typical case: 3 attempts on `adapter`, 10 seconds apart.",
]))

// Keys that would reach an object's prototype.
export const RESERVED_KEYS: readonly string[] = ["__proto__", "prototype", "constructor"]

// One value a manual trigger takes, given as text like other canvas fields and converted to its type when a Run starts.
export const TriggerInput = z.object({
  // One top-level name, so fl0 run's dotted keys and Start Run's paths reach it, and never a prototype's.
  key: z.string()
    .regex(/^[A-Za-z_][\w-]*$/, "must be one name of letters, digits, _ and -, starting with a letter or _")
    .refine(k => !RESERVED_KEYS.includes(k), "is reserved")
    .meta(fieldHelp([
      "The input's name: nodes read it as `{{trigger.<key>}}`, and `fl0 run` and a subflow Node's `input` fill it by this name.",
      "One name, with no dots: an `object` input holds the fields inside it.",
    ], ["issue"])),
  type: z.enum(["string", "number", "boolean", "object"]).default("string").meta(fieldHelp([
    "What the value is: `string` (the default), `number`, `boolean` (`true` or `false`) or `object` (JSON).",
    "Only `fl0 run` and Start Run convert the text they're given to it, and refuse a value that doesn't convert.",
    "A subflow Node passes its `input` as given: text, or the value of a whole `{{…}}` template.",
  ])),
  required: z.boolean().default(false).meta(fieldHelp([
    "Whether a Run can't start without it. Defaults to `false`.",
  ])),
  default: z.string().optional().meta(fieldHelp([
    "The value used when none is given, as text, converted to the input's type; only `fl0 run` and Start Run fill it in.",
    "A subflow Node fills in no defaults, so give the key in its `input`.",
  ], ["false"])),
  description: z.string().optional().meta(fieldHelp([
    "What the input is for, shown where someone fills it in.",
  ], ["The ticket to build"])),
})
export type TriggerInput = z.infer<typeof TriggerInput>
export const TRIGGER_INPUT_TYPES = TriggerInput.shape.type.unwrap().options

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
  catchupMin: z.number().positive().optional().meta(fieldHelp([
    "For a cron trigger, how many minutes back a tick missed while `fl0 watch` was down is still made up, once, on its next start.",
    "Without it a missed tick is never made up.",
  ], ["120"])),
  overlap: z.enum(["skip", "queueLatest", "cancelRunning"]).optional().meta(fieldHelp([
    "What happens when an event or tick arrives while a run for the same ticket, or from the same cron trigger, is still going.",
    "`skip` (the default): the event is dropped.",
    "`queueLatest`: the newest waiting event is kept, and a run starts from it when the current run ends.",
    "`cancelRunning`: the current run is stopped, as `fl0 stop` does, and a run starts from the new event.",
  ])),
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
  inputs: z.array(TriggerInput).optional().meta(fieldHelp([
    "For a manual trigger, the inputs a Run takes, each read as `{{trigger.<key>}}`.",
    "Start Run asks for them, `fl0 run <flow> key=value` and a subflow Node's `input` fill them.",
    "Left out, they are guessed from the `{{trigger.…}}` templates the Flow reads.",
  ], [[{ key: "issue", type: "object", required: true, description: "The ticket to build" }]])),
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
  provider: z.enum(PROVIDER_IDS).optional().meta(fieldHelp([
    "The LLM the agent runs on: `claude` or `chatgpt` (OpenAI's Codex). Left out, `claude`.",
    "Each provider is set up once per folder; see the README.",
  ], ["chatgpt"])),
  tools: z.array(z.string()).default(["Read", "Edit", "Bash", "Skill"]).meta(fieldHelp([
    "The tools the agent may use, by their Claude Code names, which every provider maps onto its own. Defaults to `Read`, `Edit`, `Bash` and `Skill`.",
    "A reviewer that only reads: `Read`, `Glob`, `Grep`. An MCP tool goes by its full name, such as `mcp__server__tool`.",
  ])),
  model: z.string().optional().meta(fieldHelp([
    "The model the agent runs on, one of its provider's, such as `claude-sonnet-5-5`. Left out, the provider's default model is used.",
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

// A script or gate runs a shell and a script, or a program with no shell; never both (ADR 0027).
const command = (example: { shell: string; script: string }) => ({
  shell: z.enum(SHELLS).optional().meta(fieldHelp([
    "The shell that runs the script: `sh`, `bash`, `node`, or `ts` for TypeScript that Node runs with its types stripped. Leave it out to run a program with no shell, in `cmd`.",
  ], [example.shell])),
  script: z.string().optional().meta(fieldHelp([
    "The script the shell runs in the run's workspace. It takes `{{…}}` templates.",
    "Each value reaches the script as its own argument, never as code, so a title such as `$(rm -rf ~)` stays text. In `node` and `ts` a `{{…}}` is a string expression.",
    "",
    "`git push origin {{run.branch}}`",
    "`grep -c {{trigger.issue.key}} CHANGELOG.md`",
  ], [example.script])),
  cmd: z.array(z.string()).min(1).optional().meta(fieldHelp([
    "A program with no shell, one argument per box, in place of `shell` and `script`. Each part takes `{{…}}` templates, and a value stays one argument.",
  ], [["pnpm", "turbo", "run", "test"]])),
})

// Whether a gate or script Node may reuse an earlier attempt's result instead of running.
const cache = z.enum(["off", "tree"]).optional().meta(fieldHelp([
  "`tree` reuses the last result when the worktree's git tree (untracked files included), the command after its `{{…}}` values are filled in, and the env fl0 adds are all unchanged: the exit code, output and port of the earlier attempt, in this Run or an earlier Run of the same Flow version.",
  "The key leaves out `FL0_RUN_ID` and anything outside the worktree, so leave a command whose result depends on them uncached: it would replay an earlier Run's result.",
  "Leave it out, or `off`, to run the command every time. `fl0 run --no-cache` and `fl0 retry --no-cache` run it anyway.",
], ["tree"]))

// Exactly one of shell and script, or cmd.
function oneCommand(node: { shell?: unknown; script?: unknown; cmd?: unknown }, ctx: z.RefinementCtx) {
  const shell = node.shell !== undefined || node.script !== undefined
  if (shell && node.cmd !== undefined) ctx.addIssue({ code: "custom", path: ["cmd"], message: "has both shell/script and cmd: keep one" })
  else if (!shell && node.cmd === undefined) ctx.addIssue({ code: "custom", path: ["script"], message: "needs shell and script, or cmd" })
  else if (shell && (node.shell === undefined || node.script === undefined)) ctx.addIssue({ code: "custom", path: [node.shell === undefined ? "shell" : "script"], message: "needs shell and script, or cmd" })
}

export const ScriptNode = Base.extend({
  type: z.literal("script"),
  ...command({ shell: "sh", script: "git push origin {{run.branch}}" }),
  cache,
  timeoutSec: z.number().int().positive().default(600).meta(fieldHelp([
    "Seconds the command may run before it is stopped. Defaults to `600`.",
    "A non-zero exit, or running out of time, fails the node with cause `script`.",
    "Its output is `{ exitCode, stdout, durationMs }`; `stdout` holds the tail of stdout and stderr together, as `{{nodes.<id>.output.stdout}}`.",
  ], [600])),
  retry,
}).superRefine(oneCommand)

export const GateNode = Base.extend({
  type: z.literal("gate"),
  ...command({ shell: "sh", script: "npm test && npm run lint" }),
  cache,
  timeoutSec: z.number().int().positive().default(1800).meta(fieldHelp([
    "Seconds the command may run before it is stopped. Defaults to `1800`.",
    "Exit code `0` leaves on the pass port; any other, a timeout included, on fail. A gate never fails its node.",
    "Its output is `{ exitCode, stdout, durationMs }`, so a fail edge can pass `{{nodes.<id>.output.stdout}}` back to an agent.",
  ], [1800])),
  retry,
}).superRefine(oneCommand)

// The way out a switch takes when no case holds.
export const OTHERWISE = "otherwise"

export const SwitchCase = z.object({
  id: Id.meta(fieldHelp([
    "The case's name, and the port its edges leave on: lowercase letters, digits and dashes, starting with a letter.",
    "`otherwise` is taken: every switch has it, for when no case holds.",
  ], ["approved"])),
  when: z.string().meta(fieldHelp([
    "A JSONata expression over the run: `trigger`, `nodes.<id>.output`, `edges.<id>.traversals` and `run`. JSONata, not `{{…}}` templates.",
    "The first case that is truthy is taken.",
    "",
    "`nodes.review.output.approved`",
    "`$contains(nodes.update.output.stdout, \"conflicts\")`",
  ], ["nodes.review.output.approved"])),
})

export const DecisionNode = Base.extend({
  type: z.literal("decision"),
  mode: z.enum(["expr", "switch", "judge"]).meta(fieldHelp([
    "How the decision is made.",
    "`expr`: a boolean. Evaluates a JSONata expression and leaves on yes or no.",
    "`switch`: takes the first of its cases that holds, or `otherwise`.",
    "`judge`: has a small Claude model weigh a rubric and choose yes or no.",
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
    "For judge mode, what the judge weighs to answer yes or no. Takes `{{…}}` templates.",
    "It also sees the trigger and every node's latest output, but has no tools.",
  ], ["Does the change do what the ticket asks, and nothing more?"])),
  cases: z.array(SwitchCase).optional().meta(fieldHelp([
    "For switch mode, the ways out, checked from the top. Each needs an edge, and so does `otherwise`.",
    "A case whose edges have all been taken as often as their `maxTraversals` allows is skipped, so a loop's limit is all it needs to stop going round.",
    "The node's output is `{ choice }`, the id of the case taken or `otherwise`.",
  ], [[{ id: "approved", when: "nodes.review.output.approved" }]])),
})

// Undo args render when the undo runs, after the node, so they may read its own output.
export const StoreUndo = z.object({
  op: z.string().meta(fieldHelp([
    "Which of the node's adapter's operations takes back what the node did, such as `closePullRequest`.",
  ], ["closePullRequest"])),
  args: z.record(z.string(), z.string()).default({}).meta(fieldHelp([
    "The undo op's inputs, each given as text that takes `{{…}}` templates, and may read the node's own output.",
    "`number` = `{{nodes.pr.output.number}}`",
  ], [{ number: "{{nodes.pr.output.number}}" }])),
})

export const StoreNode = Base.extend({
  type: z.literal("store"),
  adapter: z.string().meta(fieldHelp([
    "The adapter whose operation this node runs, such as `github`, `itsaplan` or `rocketchat`.",
  ], ["github"])),
  op: z.string().meta(fieldHelp([
    "Which of the adapter's operations to run, such as `openPullRequest` or `moveIssue`.",
    "Its result is the node's output: after `openPullRequest`, `{{nodes.pr.output.url}}`.",
    "A failure has cause `adapter`, for a retry to match, or `adapter:refused` when the op says retrying can't help; that is not retried.",
  ], ["openPullRequest"])),
  args: z.record(z.string(), z.string()).default({}).meta(fieldHelp([
    "The operation's inputs, each given as text that takes `{{…}}` templates; the adapter checks and converts them when the node runs.",
    "`key` = `{{trigger.issue.key}}`, `column` = `In Progress`",
  ], [{ key: "{{trigger.issue.key}}" }])),
  undo: StoreUndo.optional().meta(fieldHelp([
    "The op that takes back what this node did, run on the same `adapter` if the Run fails or is stopped after it.",
    "Left out, the node has nothing to undo.",
  ], [{ op: "closePullRequest", args: { number: "{{nodes.pr.output.number}}" } }])),
  retry,
})

// Where a human node asks: a channel type an adapter provides, or the built-in "ui", with config strings that may hold {{...}} templates.
export const HumanChannel = z.object({ type: z.string().min(1) }).catchall(z.string())

const Choices = z.array(z.string().min(1)).min(1).superRefine((choices, ctx) => {
  choices.forEach((c, i) => {
    if (choices.indexOf(c) < i) ctx.addIssue({ code: "custom", path: [i], message: `choice "${c}" is listed twice` })
  })
})

// A pick's choices, or a form field's, may be one whole {{…}} template, rendered to a list when the node runs, so they can change from Run to Run.
const WholeTemplate = z.string().regex(/^\{\{[^}]+\}\}$/, "must be one whole {{…}} template that names a list")

// How a human node may be answered: one of some choices, any number of them, or a form whose fields are each text or one of some choices; left out, free text.
export const HumanOptions = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("choice"), choices: Choices }),
  z.object({ kind: z.literal("pick"), choices: z.union([Choices, WholeTemplate]) }),
  z.object({
    kind: z.literal("form"),
    // A field's value is a {{…}} template rendered when the node asks, so the person edits a draft rather than typing it.
    fields: z.array(z.object({ name: z.string().min(1), label: z.string(), choices: z.union([Choices, WholeTemplate]).optional(), value: z.string().optional() })).min(1).superRefine((fields, ctx) => {
      fields.forEach((f, i) => {
        // Templated choices may render to the value, so only an all-literal field is checked here; rendering drops a value that misses.
        if (fields.findIndex(o => o.name === f.name) < i) ctx.addIssue({ code: "custom", path: [i, "name"], message: `field "${f.name}" is listed twice` })
        if (Array.isArray(f.choices) && f.value !== undefined && ![f.value, ...f.choices].some(t => t.includes("{{")) && !f.choices.includes(f.value)) ctx.addIssue({ code: "custom", path: [i, "value"], message: `value "${f.value}" is not one of the choices` })
      })
    }),
  }),
])
export type HumanOptions = z.infer<typeof HumanOptions>

// A string for free text or a choice; a pick gives the choices taken, maybe none; a form gives its values by field name.
export type HumanAnswer = string | string[] | Record<string, string>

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
    "`{ \"kind\": \"pick\", \"choices\": \"{{nodes.keep.output.titles}}\" }`: any number of them, ticked as checkboxes; the answer is a list, maybe empty.",
    "`{ \"kind\": \"form\", \"fields\": [{ \"name\": \"reason\", \"label\": \"Why?\" }] }`",
    "`{ \"kind\": \"form\", \"fields\": [{ \"name\": \"title\", \"label\": \"Title\", \"value\": \"{{nodes.draft.output.title}}\" }] }`: the field opens holding the value; the output's `edited` lists the fields the person changed.",
    "A field's `choices` are a list, or one template that names a list, such as `\"{{nodes.draw.output.names}}\"`: the person takes one of them.",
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
    "It runs as a child Run, and its result is this node's output: each of the child's nodes' outputs, such as `{{nodes.checks.output.output.lint.stdout}}`.",
    "A child Run that doesn't succeed fails this node with cause `subflow`.",
    "The child Flow can't wait on a person: a child Run that reaches a human Node is stopped and fails this node.",
    "Child Runs spend this Run's budget: each gets no more than this Run has left, and once that is spent no more start and the node fails with cause `run:budget`.",
  ], ["run-checks"])),
  each: z.string().optional().meta(fieldHelp([
    "A list to run the Flow once for each item of, such as `nodes.list.output.issues`; by default one child Run at a time and in order.",
    "`input` reads the item as `{{item}}` and its place in the list as `{{index}}`. The node's output is then the list of the child Runs' results.",
  ], ["nodes.list.output.issues"])),
  concurrency: z.number().int().min(1).optional().meta(fieldHelp([
    "How many child Runs go at once, only with `each`. Defaults to `1`.",
    "Children still share what is left of this Run's budget, and agent nodes in them still count against `maxAgents`.",
    "A child Flow that works in its parent's workspace can't go side by side.",
  ], [4])),
  toleratedFailures: z.union([z.number().int().nonnegative(), z.string().regex(/^\d{1,3}%$/, "a whole number or a percentage such as 20%")]).optional().meta(fieldHelp([
    "How many child Runs may fail, as a number or a share of the items, only with `each`.",
    "Once set, a failed child doesn't stop the list: the node fails with cause `subflow` only when more fail than this allows, and then starts no more and stops those still going.",
    "The output is then `{ items: [{ status, runId, output?, failure? }], failed, succeeded }` in item order, so `{{nodes.<id>.output.failed}}` counts the failures.",
    "",
    "`3`, `\"20%\"`",
  ], [3])),
  input: z.record(z.string(), z.string()).optional().meta(fieldHelp([
    "What the child Run is triggered with, each value given as text that takes `{{…}}` templates. The child reads it as `{{trigger.…}}`.",
    "A value that is one whole template keeps its type, so `{{item}}` passes a number or an object on as it is.",
    "Left out, the child gets the item, or without `each` this Run's own trigger.",
    "",
    "`path` = `{{item.path}}`, `branch` = `{{run.branch}}`",
  ], [{ path: "{{item.path}}" }])),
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

// `when` is JSONata, evaluated against the run context plus `output`: the source node's output, or { reason, kind } on the run's error edge.
// `edges.<id>.traversals` counts how often each edge was taken, so a loop can branch off before its maxTraversals fails the run.
// Both ends name their port (ADR 0035).
export const Edge = z.object({
  id: Id.meta(fieldHelp([
    "The edge's id, unique in the Flow: lowercase letters, digits and dashes, starting with a letter.",
    "A `when` reads how often it was taken as ``edges.`retry-build`.traversals``; backticks, since JSONata reads a dash as minus.",
  ], ["retry-build"])),
  from: z.object({
    node: z.string().meta(fieldHelp(["The id of the node the edge leaves, or `run` for the run's error edge."])),
    port: z.string().meta(fieldHelp([
      "Which of its source's ways out the edge leaves on, set by the handle it was drawn from: a gate's `pass` or `fail`, a decision's `yes` or `no`, or the case a switch takes, a human node's `answered` or `timeout`, or `out`. The run's is `error`.",
      "To move it, draw the edge again from the other handle.",
    ])),
  }),
  to: z.object({
    node: z.string().meta(fieldHelp(["The id of the node the edge leads to."])),
    port: z.string().meta(fieldHelp(["Which of its target's ways in the edge arrives on: `in`, the only one there is. A trigger has none."])),
  }),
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
    "Needing it once more stops the run as stuck, taking its error edge if it has one. A switch moves on to its next case instead.",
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
  // Each agent Node starts a Claude Code process, so a wide fan-out is held to this many at a time.
  maxAgents: z.number().int().positive().default(2).meta(fieldHelp([
    "The most agent nodes a run has going at once, counting those in its child Runs, since each starts a Claude Code process. Defaults to `2`.",
    "Further ones wait for a slot, in the Flow's order. Other nodes that are ready all run side by side.",
  ], [2])),
  // Left out is true; the engine reads it as `undoOnFailure !== false`.
  undoOnFailure: z.boolean().optional().meta(fieldHelp([
    "When a run fails or is stopped, the undos of the store visits it made run newest first, before the error edge.",
    "Left out, it is `true`.",
  ], [false])),
  // Counted by the watcher, over the Runs its triggers start; a Run waiting on a person doesn't count.
  maxRuns: z.number().int().positive().optional().meta(fieldHelp([
    "The most runs of this Flow its triggers may have going at once. Further ones wait their turn, oldest first.",
    "Left out, there is no limit. A run started by hand isn't counted or held back.",
  ], [2])),
  // Read by the watcher each time a Run its triggers started ends; overrides fl0.yaml's flows.pauseAfterFailures (ADR 0034).
  pauseAfterFailures: z.number().int().positive().optional().meta(fieldHelp([
    "After this many failed runs in a row, the watcher switches the Flow off and says which runs failed. Switching it on starts the count again.",
    "Left out, fl0.yaml's `flows.pauseAfterFailures` applies; with neither, the Flow is never switched off for failing.",
  ], [3])),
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

// Where a run's nodes work: the folder fl0 runs in, a git worktree of its own on a branch named from the trigger, or its parent Run's.
export const Workspace = z.discriminatedUnion("type", [
  z.object({ type: z.literal("shared") }),
  z.object({ type: z.literal("worktree"), branch: z.string().min(1).meta(fieldHelp([
    "The branch the run's own git worktree is made on; nodes read it as `{{run.branch}}`.",
    "Takes `{{trigger.…}}` and `{{run.id}}` templates only, as it is named before any node runs.",
    "`run/{{trigger.issue.key}}`, `run/review-{{trigger.number}}`, `run/{{run.id}}` (the default)",
  ], ["run/{{trigger.issue.key}}"])),
  base: z.string().optional().meta(fieldHelp([
    "The remote branch the Run's branch starts from, and merges in on a later Run; the remote's default branch when left out or it renders empty.",
    "Takes `{{trigger.…}}` and `{{run.id}}` templates only; a branch it names that the remote lacks fails the Run rather than build on the default.",
    "`{{trigger.stacksOn.branch}}`, to build a ticket on its blocker's branch",
  ], ["{{trigger.stacksOn.branch}}"])) }),
  z.object({ type: z.literal("inherit") }).meta(fieldHelp([
    "Works in the workspace and on the branch of the Run that started it as a subflow; a Flow with this can't run on its own.",
  ])),
])

export const SubflowOutput = z.object({
  key: z.string().min(1).meta(fieldHelp(["The output's name: the parent reads it as `{{nodes.<subflow node>.output.<key>}}`."], ["approved"])),
  type: z.enum(["string", "number", "boolean", "object"]).meta(fieldHelp(["What the output holds; a value that isn't one fails the parent's subflow Node with `subflow:output`."], ["boolean"])),
  description: z.string().optional().meta(fieldHelp(["What the output means, for whoever uses the Subflow."])),
  value: z.string().meta(fieldHelp([
    "A `{{…}}` template read against the Subflow's Run when it succeeds, such as `{{nodes.post-review.output.approved}}`.",
  ], ["{{nodes.post-review.output.approved}}"])),
})
export type SubflowOutput = z.infer<typeof SubflowOutput>

export const NO_ERROR_PORT = "a node has no error port; give it a retry policy, or handle failures on the run's error port"

export const NOTE_COLORS = ["yellow", "blue", "green", "red", "purple", "grey"] as const

// A sticky note on the canvas: kept in the Flow's file and reviewed with it, but not part of its graph (ADR 0036).
export const Note = z.object({
  id: Id.meta(fieldHelp(["The note's id, unique among the Flow's notes; it may match a Node's id."], ["why-review-loop"])),
  x: z.number().meta(fieldHelp(["Where the note's top-left corner sits on the canvas, across, in pixels. The engine ignores it."], [200])),
  y: z.number().meta(fieldHelp(["Where the note's top-left corner sits on the canvas, down, in pixels. The engine ignores it."], [80])),
  width: z.number().positive().meta(fieldHelp(["How wide the note is, in pixels; size it to cover the Nodes it frames."], [480])),
  height: z.number().positive().meta(fieldHelp(["How tall the note is, in pixels."], [240])),
  text: z.string().meta(fieldHelp(["What the note says, in markdown: what a group of Nodes is for, or why a limit was chosen."], ["Reviews loop at most **3** times: a fourth rarely finds more."])),
  color: z.enum(NOTE_COLORS).optional().meta(fieldHelp(["The note's colour; drawn yellow when unset."], ["blue"])),
})

// A Flow's fields before it is migrated and refined, for forms that read the shape.
export const FlowFields = z.object({
  id: Id.meta(fieldHelp([
    "The Flow's id, used in file names and links: lowercase letters, digits and dashes, starting with a letter.",
    "A saved Flow keeps its id.",
  ], ["ticket-to-pr"])),
  name: z.string().meta(fieldHelp(["The Flow's name, as people see it in lists and on the canvas."], ["Ticket to PR"])),
  runTitle: z.string().trim().min(1).optional().meta(fieldHelp([
    "What each Run of this Flow is called in lists, filled in once as the Run starts.",
    "It can only use `{{trigger.…}}` and `{{run.id}}`.",
    "Left out, or when it fills in as nothing, a Run is named after its trigger's ticket, pull request or schedule, or else after the Flow.",
  ], ["{{trigger.issue.key}} {{trigger.issue.title}}"])),
  version: z.number().int().nonnegative(),
  // The file format, not the save count: reading migrates a Flow to FLOW_FORMAT, so a save always writes that.
  format: z.number().int().positive().optional().meta(fieldHelp([
    "The format the Flow's file is written in, which fl0 sets: it is not `version`, which counts saves.",
    "A Flow without one is format 1. fl0 migrates an older format when it reads the Flow, and writes the current one on the next save.",
  ])),
  kind: z.enum(["flow", "subflow"]).optional().meta(fieldHelp([
    "`subflow`: a Flow a subflow Node runs, with the inputs its manual trigger declares and the `outputs` it gives back. Never armed by the watcher.",
    "Left out, or `flow`: a Flow a trigger starts.",
  ], ["subflow"])),
  outputs: z.array(SubflowOutput).optional().meta(fieldHelp([
    "For a Subflow, what it gives back: the parent reads each as `{{nodes.<subflow node>.output.<key>}}`.",
  ], [[{ key: "approved", type: "boolean", value: "{{nodes.post-review.output.approved}}" }]])),
  policy: Policy,
  workspace: Workspace.default({ type: "shared" }),
  nodes: z.array(Node).min(1),
  edges: z.array(Edge),
  notes: z.array(Note).optional().meta(fieldHelp([
    "Sticky notes on the canvas, in markdown: what a group of Nodes is for, or why a limit was chosen.",
    "Kept in the Flow's file and reviewed with it; the engine ignores them, and they are not part of the graph's hash.",
  ])),
})

// Migrated before it is validated, so every reader of a Flow gets the current format; a newer format is an issue on `format`.
const migrated = (input: unknown, ctx: z.RefinementCtx) => {
  const result = migrateFlow(input)
  if (result.ok) return result.flow
  ctx.addIssue({ code: "custom", path: ["format"], message: result.message })

  return z.NEVER
}

export const Flow = z.preprocess(migrated, FlowFields.superRefine(({ edges }, ctx) => {
  for (const edge of edges) {
    if (edge.on === "failure") ctx.addIssue({ code: "custom", path: ["edges", edge.id, "on"], message: NO_ERROR_PORT })
  }
}))

export type Flow = z.infer<typeof Flow>
export type FlowNode = z.infer<typeof Node>
export type FlowEdge = z.infer<typeof Edge>
export type FlowNote = z.infer<typeof Note>
export type RetryPolicy = z.infer<typeof Retry>
export type HumanChannel = z.infer<typeof HumanChannel>
export type FlowWorkspace = z.infer<typeof Workspace>
export type NodeType = FlowNode["type"]
export type DecisionMode = z.infer<typeof DecisionNode>["mode"]
export type SwitchCase = z.infer<typeof SwitchCase>
export const NODE_TYPES = Node.options.map(o => o.shape.type.value) as NodeType[]
// The node types that take a retry policy.
export const RETRY_TYPES = Node.options.filter(o => "retry" in o.shape).map(o => o.shape.type.value) as NodeType[]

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
  // In expr mode, yes when the output is truthy in JSONata's $boolean sense, else no; in judge mode, whichever the model chose. A switch has its cases instead: see portsOf.
  decision: [{ id: "yes", kind: "branch", label: "yes" }, { id: "no", kind: "branch", label: "no" }],
  human: [{ id: "answered", kind: "out", label: "answered" }, { id: "timeout", kind: "timeout", label: "timeout" }],
  // An End closes its branch, so it has no way out.
  end: [],
}

// The run's one way out, so its kind is out; the id says it is for errors.
export const RUN_PORTS: readonly Port[] = [{ id: "error", kind: "out", label: "error" }]

// The one way into a node.
export const IN_PORT = "in"

// A node's in ports: a trigger starts a run, so nothing leads into it.
export function inPortsOf({ type }: Pick<PortSource, "type">): readonly string[] {
  return type === "trigger" ? [] : [IN_PORT]
}

// What a node's ports depend on: its type and, for a decision, whether it is a switch.
export type PortSource = { type: NodeType; mode?: DecisionMode; cases?: readonly { id: string }[] }

export function isSwitch(node: PortSource): boolean {
  return node.type === "decision" && node.mode === "switch"
}

// A node's out ports, the first its default: a switch's are its cases in order, then otherwise; any other's are its type's.
export function portsOf(node: PortSource): readonly Port[] {
  if (!isSwitch(node)) return PORTS[node.type]

  return [...(node.cases ?? []).map(c => c.id), OTHERWISE].map(id => ({ id, kind: "branch", label: id }))
}

// The run's error edge, or a node's old failure edge, which only a version that no longer validates still has.
export const isFailure = (edge: Pick<FlowEdge, "from" | "on">): boolean =>
  edge.on === "failure" || (edge.from.node === RUN_SOURCE && edge.from.port === "error")
