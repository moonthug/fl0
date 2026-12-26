import { tmpdir } from "node:os"
import { query as sdkQuery, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { RUN_FIELDS, suggestKindOf, templateRefs, type FlowNode, type SuggestContext, type SuggestKind, type SuggestRequest } from "@fl0/graph"

// One call to Claude: a system prompt and a user prompt in, the text of its answer out.
export type SuggestCall = { system: string; prompt: string; model: string; signal: AbortSignal }
export type SuggestFn = (call: SuggestCall) => Promise<string>

// Thrown when Claude can't be reached or stops without an answer; its message is for the person.
export class SuggestError extends Error {}

export type Suggestion = string | string[]
type Parsed = { ok: true; value: Suggestion } | { ok: false; error: string }

type QueryFn = (params: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>

// A suggestion is one short answer: past these it is stopped rather than left to run up cost or keep the popover waiting.
export const SUGGEST_BUDGET_USD = 0.25
export const SUGGEST_TIMEOUT_MS = 90_000

// The engine's own way to Claude (the Agent SDK on the server's Claude Code login), with every tool off so a suggestion can only write text.
export function claudeSuggest(query: QueryFn = sdkQuery, timeoutMs = SUGGEST_TIMEOUT_MS): SuggestFn {
  return async ({ system, prompt, model, signal }) => {
    const abortController = new AbortController()
    const timer = setTimeout(() => abortController.abort(), timeoutMs)
    const stop = () => abortController.abort()
    signal.addEventListener("abort", stop, { once: true })

    try {
      const messages = query({
        prompt,
        options: {
          model,
          systemPrompt: system,
          tools: [],
          allowedTools: [],
          permissionMode: "dontAsk",
          maxTurns: 1,
          maxBudgetUsd: SUGGEST_BUDGET_USD,
          effort: "low",
          // No settings, plugins or MCP servers of the user's or a repo's, and nothing kept on disk.
          settingSources: [],
          strictMcpConfig: true,
          persistSession: false,
          cwd: tmpdir(),
          abortController,
        },
      })
      for await (const message of messages) {
        if (message.type !== "result") continue
        if (message.subtype !== "success") throw new SuggestError(`Claude stopped without an answer (${message.subtype})`)
        if (message.is_error) throw new SuggestError(`Claude couldn't answer: ${message.result.trim().slice(0, 300)}`)

        return message.result
      }
      throw new SuggestError("Claude ended without an answer")
    } catch (err) {
      if (signal.aborted) throw new SuggestError("the suggestion was cancelled")
      if (abortController.signal.aborted) throw new SuggestError(`Claude took longer than ${timeoutMs / 1000} seconds`)
      if (err instanceof SuggestError) throw err

      throw new SuggestError(`Claude couldn't be reached: ${(err as Error).message.slice(0, 300)}`)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener("abort", stop)
    }
  }
}

const TEMPLATES = [
  "Values from the run are written as `{{…}}` templates, filled in as text when the node starts:",
  "- `{{trigger.<path>}}`: the payload of the event that started the run (its schema is under \"Trigger payload\").",
  "- `{{nodes.<id>.output.<path>}}`: the output of an upstream node, by its id (each one's output schema is under \"Upstream nodes\").",
  `- \`{{run.id}}\`, \`{{run.branch}}\`, \`{{run.failure.reason}}\`: this run's own fields (${JSON.stringify(RUN_FIELDS)}).`,
  "Only the nodes listed under \"Upstream nodes\" can have run before this one: never reference any other node id, and only paths their output schemas have.",
  "A reference to anything else renders as an empty string. An object or array renders as JSON.",
].join("\n")

const ONLY_VALUE = "Answer with the value only: no preamble, no explanation, no Markdown code fence around it."

const RULES: Record<SuggestKind, string> = {
  prompt: [
    "You write the prompt for an agent node: a Claude Code agent that works in the run's workspace with the tools and skills listed in its settings, and must finish with JSON matching its `output` schema.",
    TEMPLATES,
    "Write a clear, specific task: what to do, with which inputs from the run, and what done looks like. Don't restate the output schema field by field; the agent is given it.",
    ONLY_VALUE,
  ].join("\n\n"),
  command: [
    "You write the command for a script or gate node, run in the run's workspace.",
    "The command is an argv array: the program, then one string per argument. It runs WITHOUT a shell, so pipes, `&&`, globs, redirects and `$VARS` do nothing unless you run a shell yourself.",
    "Every part takes `{{…}}` templates, and a value rendered into a part stays exactly one argument.",
    TEMPLATES,
    [
      "When the command needs shell features, use `[\"sh\", \"-c\", \"<script>\", \"<name>\", \"<arg1>\", …]`: the parts after the script are its `$0`, `$1`, `$2`…",
      "Never put a `{{…}}` template inside the script itself, where a value could be read as shell code: pass each one as its own part after the name, and read it in the script as a quoted \"$1\", \"$2\"…",
      "Example: [\"sh\", \"-c\", \"grep -c \\\"$1\\\" CHANGELOG.md\", \"count\", \"{{trigger.issue.key}}\"]",
    ].join("\n"),
    "A script node fails on a non-zero exit; a gate leaves on its pass port with exit code 0 and on fail otherwise. Either finishes with `{ exitCode, stdout, durationMs }`.",
    "Answer with a JSON array of strings and nothing else: no preamble, no explanation, no code fence.",
  ].join("\n\n"),
  script: [
    "You write the script for a script or gate node: run by the shell in its settings' `shell` (`sh`, `bash` or `node`) in the run's workspace.",
    TEMPLATES,
    "Put each `{{…}}` where its value is used, unquoted: fl0 passes every value to the script as its own argument, never as code, and quotes it for the shell. In `node` a `{{…}}` stands for a string expression.",
    "Example (sh): git push origin {{run.branch}}",
    "A script node fails on a non-zero exit; a gate leaves on its pass port with exit code 0 and on fail otherwise. Either finishes with `{ exitCode, stdout, durationMs }`.",
    ONLY_VALUE,
  ].join("\n\n"),
  expression: [
    "You write the expression for a decision node in expr mode. It is JSONata, not `{{…}}` templates.",
    "It is evaluated over the run's data: `trigger` (the trigger's payload), `nodes.<id>.output` (an upstream node's output), `edges.<id>.traversals` (how often an edge has been taken) and `run` (`run.id`, `run.branch`).",
    "Only the nodes listed under \"Upstream nodes\" can have run before this one: never reference any other node id. An id with a dash needs backticks in JSONata: nodes.`run-tests`.output.",
    "A truthy result leaves on the yes port, anything else on no; the result is also the node's output.",
    ONLY_VALUE,
  ].join("\n\n"),
  rubric: [
    "You write the rubric for a decision node in judge mode: plain text (not templated) saying what a judge should weigh to answer yes or no.",
    "Make it specific and checkable against the upstream nodes' outputs, in a few short sentences.",
    ONLY_VALUE,
  ].join("\n\n"),
  question: [
    "You write the question for a human node: what a person is asked on its channels, such as the canvas or a chat room.",
    TEMPLATES,
    "Give the person what they need to answer without opening anything else. If the node's `options` offer choices or a form, the question must read well with those answers (it is answered by picking one, or filling the form in); without options it is answered in free text.",
    ONLY_VALUE,
  ].join("\n\n"),
}

export function systemPrompt(kind: SuggestKind): string {
  return [
    "You help someone build a Flow: a graph of nodes that a run executes in order, started by a trigger.",
    "You are asked for one field of one node. You get the Flow's name, the node, the nodes upstream of it with their output schemas, and the trigger's payload schema.",
    RULES[kind],
  ].join("\n\n")
}

export function userPrompt(req: Pick<SuggestRequest, "instruction" | "value" | "field"> & { context: SuggestContext }): string {
  const { context } = req
  const value = Array.isArray(req.value) ? (req.value.length ? JSON.stringify(req.value) : "") : (req.value ?? "")
  const instruction = req.instruction?.trim()
  const ask = value.trim()
    ? `Improve the current value${instruction ? `, as asked: ${instruction}` : "."}`
    : `Write it from scratch: ${instruction}`

  return [
    `Flow: ${context.flow.name}`,
    `Node: ${context.node.id} (${context.node.type}), labelled "${context.node.label}"`,
    `Field: ${req.field.key}`,
    `Its other settings: ${JSON.stringify(context.node.settings)}`,
    `Upstream nodes: ${context.upstream.length ? JSON.stringify(context.upstream) : "none"}`,
    `Trigger payload: ${context.trigger === undefined ? "unknown" : JSON.stringify(context.trigger)}`,
    `Current value: ${value.trim() ? value : "(empty)"}`,
    "",
    ask,
  ].join("\n")
}

const FENCE = /^```[\w-]*\n([\s\S]*?)\n?```$/

// Reads Claude's text as the field's value, and turns away what the field can't take.
export function parseSuggestion(kind: SuggestKind, text: string, context: SuggestContext): Parsed {
  const trimmed = text.trim()
  const body = (FENCE.exec(trimmed)?.[1] ?? trimmed).trim()
  if (!body) return { ok: false, error: "Claude answered with nothing" }

  if (kind !== "command") return checkRefs(kind, body, [body], context)

  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return { ok: false, error: "Claude's command wasn't a JSON array of strings" }
  }
  if (!Array.isArray(parsed) || !parsed.length || !parsed.every(p => typeof p === "string")) return { ok: false, error: "Claude's command wasn't a JSON array of strings" }
  if (!parsed[0]!.trim()) return { ok: false, error: "Claude's command has no program" }

  return checkRefs(kind, parsed, parsed, context)
}

// A template that reads a node which can't have run first renders empty, so such a suggestion is no use.
function checkRefs(kind: SuggestKind, value: Suggestion, texts: string[], context: SuggestContext): Parsed {
  if (kind === "expression" || kind === "rubric") return { ok: true, value }
  const upstream = new Set(context.upstream.map(n => n.id))
  for (const ref of texts.flatMap(templateRefs)) {
    const [root, id] = ref.split(".")
    const known = root === "trigger" || root === "run" || (root === "nodes" && id !== undefined && upstream.has(id))
    if (!known) return { ok: false, error: `Claude's answer reads {{${ref}}}, which isn't available to this node` }
  }

  return { ok: true, value }
}

export const kindOf = (field: { type: string; key: string }) => suggestKindOf(field.type as FlowNode["type"], field.key)!
