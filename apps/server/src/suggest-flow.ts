import { tmpdir } from "node:os"
import { query as sdkQuery, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import type { SkillInfo } from "@fl0/engine"
import {
  FLOW_FORMAT, FLOW_SUGGEST_LIMITS, FlowFields, FlowSuggestRequest, IN_PORT, PORTS, portsOf, RUN_FIELDS, RUN_SOURCE, validateFlow,
  type AdapterCatalog, type Flow, type FlowSuggestEvent, type Issue, type JsonSchema, type OutputCatalog, type PortSource,
} from "@fl0/graph"
import { z } from "zod"
import { SuggestError } from "./suggest.ts"

// One call to Claude for a Flow: its prose arrives through onText as it is written, and the whole answer comes back with what it cost.
export type FlowCall = { system: string; prompt: string; model: string; budgetUsd: number; signal: AbortSignal; onText: (delta: string) => void }
export type FlowCallResult = { text: string; costUsd: number }
export type FlowSuggestFn = (call: FlowCall) => Promise<FlowCallResult>

type QueryFn = (params: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>

// A whole Flow takes far longer than one field: these cap the request in all, repair rounds included.
export const FLOW_SUGGEST_BUDGET_USD = 1
export const FLOW_SUGGEST_TIMEOUT_MS = 5 * 60_000
export const FLOW_REPAIR_ROUNDS = 2
export const FLOW_QUESTIONS = 2
// Less than this left isn't enough for Claude to write a Flow again, so the last draft is returned instead.
const MIN_ROUND_USD = 0.05

// The same locked-down Claude as a field suggestion, with its text streamed so the panel shows the plan as it is written.
export function claudeFlowSuggest(query: QueryFn = sdkQuery): FlowSuggestFn {
  return async ({ system, prompt, model, budgetUsd, signal, onText }) => {
    const abortController = new AbortController()
    const stop = () => abortController.abort()
    if (signal.aborted) stop()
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
          maxBudgetUsd: budgetUsd,
          effort: "medium",
          includePartialMessages: true,
          // No settings, plugins or MCP servers of the user's or a repo's, and nothing kept on disk.
          settingSources: [],
          strictMcpConfig: true,
          persistSession: false,
          cwd: tmpdir(),
          abortController,
        },
      })
      for await (const message of messages) {
        if (message.type === "stream_event") {
          const event = message.event
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") onText(event.delta.text)
          continue
        }
        if (message.type !== "result") continue
        if (message.subtype === "error_max_budget_usd") throw new SuggestError(`Claude reached the $${FLOW_SUGGEST_BUDGET_USD} limit before it finished`)
        if (message.subtype !== "success") throw new SuggestError(`Claude stopped without an answer (${message.subtype})`)
        if (message.is_error) throw new SuggestError(`Claude couldn't answer: ${message.result.trim().slice(0, 300)}`)

        return { text: message.result, costUsd: message.total_cost_usd }
      }
      throw new SuggestError("Claude ended without an answer")
    } catch (err) {
      if (signal.aborted) throw new SuggestError("the request was stopped")
      if (err instanceof SuggestError) throw err

      throw new SuggestError(`Claude couldn't be reached: ${(err as Error).message.slice(0, 300)}`)
    } finally {
      signal.removeEventListener("abort", stop)
    }
  }
}

// What Claude is told this fl0 has; adapters are the live ones, so the draft is checked exactly as a save would check it.
export type FlowSuggestContext = {
  catalog: OutputCatalog
  channels: Record<string, JsonSchema>
  skills: SkillInfo[]
  adapters?: AdapterCatalog
  savedIds: string[]
}

export type FlowRequest = z.output<typeof FlowSuggestRequest>

// ---- What Claude is told

// Compact TypeScript-like types: the full catalog is far too long to send whole.
function typeOf(schema: unknown, depth: number): string {
  if (typeof schema !== "object" || schema === null) return "any"
  const s = schema as JsonSchema
  if (Array.isArray(s.enum)) return s.enum.map(v => JSON.stringify(v)).join(" | ")
  if (s.const !== undefined) return JSON.stringify(s.const)
  const union = (s.anyOf ?? s.oneOf) as unknown[] | undefined
  if (Array.isArray(union)) return [...new Set(union.map(u => typeOf(u, depth)))].join(" | ")
  if (s.type === "array") return `${typeOf(s.items, depth)}[]`
  if (s.type !== "object") return typeof s.type === "string" ? s.type : "any"

  const props = Object.entries((s.properties ?? {}) as Record<string, unknown>)
  if (!props.length || depth <= 0) return "object"
  const required = new Set((s.required ?? []) as string[])

  return `{ ${props.map(([k, v]) => `${k}${required.has(k) ? "" : "?"}: ${typeOf(v, depth - 1)}`).join("; ")} }`
}

const firstLine = (text: unknown) => (typeof text === "string" ? text.split("\n")[0]!.trim() : "")

// One line per field a node fills in, marked required or not, with the first line of its help.
function fieldLines(schema: JsonSchema | undefined): string[] {
  const props = Object.entries((schema?.properties ?? {}) as Record<string, JsonSchema>)
  const required = new Set((schema?.required ?? []) as string[])

  return props.map(([k, v]) => {
    const help = firstLine(v.description)
    const example = Array.isArray(v.examples) ? ` (e.g. ${JSON.stringify(v.examples[0])})` : ""

    return `    - ${k}${required.has(k) ? "" : "?"}: ${typeOf(v, 1)}${help ? `: ${help}` : ""}${example}`
  })
}

function catalogText(catalog: OutputCatalog): string {
  return Object.entries(catalog).map(([id, a]) => [
    `## ${id}`,
    "Ops, for a store node (`adapter`, `op`, string `args`); the node's output is what the op returns:",
    ...Object.keys(a.ops).flatMap(op => [`- ${op} → ${typeOf(a.ops[op], 2)}`, ...fieldLines(a.opInputs?.[op])]),
    "Triggers, for a trigger node with `source: \"adapter\"` (`event`, string `config`); `{{trigger.…}}` reads the payload:",
    ...Object.keys(a.triggers).flatMap(t => [`- ${t} → payload ${typeOf(a.triggers[t], 2)}`, ...fieldLines(a.triggerConfigs?.[t])]),
  ].join("\n")).join("\n\n")
}

function channelsText(channels: Record<string, JsonSchema>): string {
  return Object.entries(channels).map(([type, schema]) => [`- ${type}`, ...fieldLines(schema)].join("\n")).join("\n")
}

function skillsText(skills: SkillInfo[]): string {
  if (!skills.length) return "None: leave every agent's `skills` empty."

  return skills.map(s => `- ${s.name}${s.description ? `: ${firstLine(s.description)}` : ""}`).join("\n")
}

const portsText = Object.entries(PORTS)
  .map(([type, ports]) => `- ${type}: ${ports.length ? ports.map(p => p.id).join(", ") : "none (it closes its branch)"}${type === "decision" ? "; in switch mode, each case's id in order, then otherwise" : ""}`)
  .join("\n")

// The rules validation enforces, and the ones it can't but a run depends on, in a line each.
const RULES = [
  "- A Flow has at least one trigger, and nothing leads into a trigger.",
  `- An edge has two ends, each a node and its port: \`{ "id": "…", "from": { "node": "<id>", "port": "<port>" }, "to": { "node": "<id>", "port": "${IN_PORT}" } }\`. Every node but a trigger has one port in, \`${IN_PORT}\`.`,
  "- Every branch ends in an End node: every node but an End has at least one edge out. An End has no edges out; set `outcome` and, when it fails, a `reason`.",
  "- An edge leaves on one of its source's ports (below): set `from.port` on every edge. No node has an error port.",
  "- The port alone routes an edge. Give an edge a `when` only for a further condition, never one that restates its port, such as `output = true` on a decision's yes edge: a judge's output never passes it.",
  `- The run has one error edge, \`"from": { "node": "${RUN_SOURCE}", "port": "error" }\`, taken when a node fails after its retries or the run is stopped. Use it at most once, usually to a failed End. Give a flaky node a \`retry\` instead.`,
  "- Branch with a decision, not with `when`s on several edges: `expr` for yes or no, `switch` for three or more ways. A switch takes its first case that holds, and every case and `otherwise` needs an edge.",
  "- To try something a few times and then give up, put `maxTraversals` on the edge of the case that loops back: a switch skips a case whose edges are used up, so no case counts tries itself.",
  "- Every loop needs `maxTraversals` on one of its edges, such as a rework loop back to an agent.",
  "- Node and edge ids are unique, lowercase letters, digits and dashes, starting with a letter. `run` is reserved.",
  "- `{{…}}` templates fill in prompts, commands, args, questions and channel config as text: `{{trigger.<path>}}` (the trigger's payload), `{{nodes.<id>.output.<path>}}` (an upstream node's output), and the run's own fields "
    + `${Object.keys((RUN_FIELDS.properties ?? {}) as object).map(k => `\`{{run.${k}}}\``).join(", ")}. A template may only read a node that always runs before it on every path.`,
  "- Edge `when` and a decision's `expr` and cases are JSONata, not templates: `output.approved = true`, ``nodes.`run-tests`.output.exitCode = 0`` (backticks around an id with a dash).",
  "- Scripts and gates run an argv array without a shell; use `[\"sh\", \"-c\", \"<script>\", \"name\", \"{{…}}\"]` for shell features and pass each template as its own argument, read as \"$1\".",
  "- An agent node's `output` is the JSON Schema of what it must finish with; downstream nodes read those fields. Give it the tools it needs and only skills from the list below.",
  "- A human node asks on at least one channel (the built-in `ui` is the canvas), has a `timeoutMin`, and leaves on `answered` or `timeout`; with `options` it is answered by a choice or a form.",
  "- Store ops and adapter triggers must be ones listed below, with every required arg or config and no others.",
  "- `policy.budgetUsd` is required. A Flow that changes code works in `workspace: { \"type\": \"worktree\", \"branch\": \"run/{{trigger.<…>}}\" }`.",
  "- Never use real-looking names the person didn't give: use placeholders they will change, such as project `PROJ`, repo `acme/widgets`, user `build-bot`, room `general`.",
].join("\n")

const FORMAT = [
  "Answer in exactly this shape:",
  "1. First, two to five short sentences of plain prose for the person, in your own words: what you will build and why it is shaped that way, or why you need to ask. No headings, lists or code.",
  "2. Then one ```json fenced block, and nothing after it, holding exactly one of:",
  "   {\"kind\": \"question\", \"question\": \"<one short question>\", \"choices\": [\"<answer>\", …]}",
  "   {\"kind\": \"flow\", \"summary\": \"<one or two sentences: what the Flow does>\", \"flow\": { <the whole Flow> }}",
  "Give `choices` (two to five short answers) whenever the question has likely answers.",
  "The Flow has `id`, `name`, `policy`, `workspace`, `nodes` and `edges`. Leave out `version`, `format` and the nodes' `x` and `y`: fl0 sets them.",
].join("\n")

export function flowSystemPrompt(ctx: FlowSuggestContext): string {
  const schema = z.toJSONSchema(FlowFields, { io: "input", unrepresentable: "any" }) as JsonSchema
  delete schema.$schema

  return [
    "You design Flows for fl0. A Flow is a graph of nodes that a run executes, started by its trigger: agents (Claude Code agents with tools), scripts, gates (a command that passes or fails), decisions, store operations on outside systems, questions to people, subflows and Ends.",
    "You build the Flow the person describes. Ask a question only when the request is too vague to build the right thing; otherwise build, choosing sensible defaults and saying what you assumed.",
    FORMAT,
    `# Rules\n${RULES}`,
    `# Node types and their ports (the first is the default)\n${portsText}`,
    `# Adapters\n${catalogText(ctx.catalog) || "None: use only manual and cron triggers, and no store nodes."}`,
    `# Channels a human node can ask on\n${channelsText(ctx.channels)}`,
    `# Skills an agent node may pin\n${skillsText(ctx.skills)}`,
    `# The Flow's JSON Schema, with each field's help\n${JSON.stringify(schema)}`,
  ].join("\n\n")
}

const transcript = (turns: FlowRequest["turns"]) =>
  turns.map(t => `${t.role === "user" ? "Person" : "You"}: ${t.text}`).join("\n\n")

export function flowUserPrompt(req: FlowRequest, questionsLeft: number): string {
  const ask = questionsLeft > 0
    ? `You may ask ${questionsLeft === 1 ? "one more question" : `up to ${questionsLeft} questions`}, one at a time, if you must.`
    : "Don't ask anything more: build the Flow now, and say what you assumed."

  return [
    `# The conversation so far\n${transcript(req.turns)}`,
    ...(req.flow === undefined ? [] : [
      `# The Flow on the canvas\n${JSON.stringify(req.flow)}`,
      "Change this Flow as the person asks rather than starting again: keep its id, and the ids of the nodes and edges you keep.",
    ]),
    ask,
  ].join("\n\n")
}

function repairPrompt(req: FlowRequest, draft: unknown, issues: Issue[]): string {
  return [
    `# The conversation so far\n${transcript(req.turns)}`,
    `# Your last draft\n${JSON.stringify(draft)}`,
    `# What checking it found\n${issues.map(i => `- ${i.path ? `${i.path}: ` : ""}${i.message}`).join("\n")}`,
    "Fix every issue and answer again in the same shape, with the whole corrected Flow. Keep the ids of nodes and edges you keep. In the prose, say in one sentence what you changed. Don't ask anything.",
  ].join("\n\n")
}

// ---- Reading the answer

const Answer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("question"), question: z.string().min(1), choices: z.array(z.string().min(1)).max(6).optional() }),
  z.object({ kind: z.literal("flow"), summary: z.string().default(""), flow: z.record(z.string(), z.unknown()) }),
])
type Answer = z.infer<typeof Answer>

const FENCED = /```(?:json)?[^\n]*\n([\s\S]*?)```/g

export function parseFlowAnswer(text: string): { ok: true; answer: Answer; prose: string } | { ok: false; error: string } {
  const blocks = [...text.matchAll(FENCED)]
  const block = blocks.at(-1)
  const json = block?.[1] ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)
  const prose = (block ? text.slice(0, block.index) : text.slice(0, Math.max(0, text.indexOf("{")))).trim()
  if (!json.trim()) return { ok: false, error: "the answer held no JSON block" }

  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch (err) {
    return { ok: false, error: `the JSON block isn't valid JSON: ${(err as Error).message}` }
  }
  const answer = Answer.safeParse(parsed)
  if (!answer.success) return { ok: false, error: `the JSON block isn't a question or a Flow: ${answer.error.issues[0]!.message}` }

  return { ok: true, answer: answer.data, prose }
}

// Passes Claude's prose on as it is written and holds back the JSON block after it.
function proseStream(emit: (text: string) => void, separator: string) {
  let full = ""
  let sent = 0
  let closed = false
  let started = false

  const send = (piece: string) => {
    const text = started ? piece : piece.trimStart()
    if (!text) return
    emit(started ? text : separator + text)
    started = true
  }

  return {
    get used() {
      return full.length > 0
    },
    push(delta: string) {
      if (closed) return
      full += delta
      if (full.trimStart().startsWith("{")) closed = true
      const fence = full.indexOf("```")
      if (fence >= 0) closed = true
      // Two characters are held back while the stream is open, as they may be the start of a fence.
      const end = fence >= 0 ? fence : closed ? sent : Math.max(sent, full.length - 2)
      const piece = full.slice(sent, end)
      sent = end
      send(fence >= 0 ? piece.trimEnd() : piece)
    },
    // A call that streamed nothing still shows its prose, all at once.
    finish(prose: string) {
      if (!full) send(prose)
    },
  }
}

// ---- Shaping the draft

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "")

// An id no saved Flow has, so accepting the draft never overwrites one.
export function freeId(wanted: string, saved: string[]): string {
  const base = slug(wanted) || "new-flow"
  if (!saved.includes(base)) return base
  let n = 2
  while (saved.includes(`${base}-${n}`)) n++

  return `${base}-${n}`
}

export const GRID_X = 300
export const GRID_Y = 220

type Positioned = { id?: unknown; x?: unknown; y?: unknown }
type Linked = { from?: unknown; to?: unknown; maxTraversals?: unknown }

// A draft is unchecked, so either end may be anything.
const nodeAt = (end: unknown): unknown => (isObject(end) ? end.node : undefined)

// Columns by the longest path from a trigger, so it reads left to right before the canvas tidies it; loop edges and the run's error edge don't push a node right.
export function layOut(nodes: Positioned[], edges: Linked[]): Map<string, { x: number; y: number }> {
  const ids = nodes.map(n => String(n.id))
  const links = edges.map(e => ({ from: String(nodeAt(e.from)), to: String(nodeAt(e.to)), limited: e.maxTraversals !== undefined }))
  const forward = links.filter(e => e.from !== RUN_SOURCE && !e.limited && ids.includes(e.from) && ids.includes(e.to))
  const column = new Map(ids.map(id => [id, 0]))
  // Relaxing once per node is enough on an acyclic graph, and stops on one that isn't.
  for (let i = 0; i < ids.length; i++) {
    for (const e of forward) column.set(e.to, Math.max(column.get(e.to)!, column.get(e.from)! + 1))
  }
  const fromRunOnly = ids.filter(id => links.some(e => e.to === id && e.from === RUN_SOURCE) && !forward.some(e => e.to === id))
  const last = Math.max(0, ...column.values())
  for (const id of fromRunOnly) column.set(id, last)

  const rows = new Map<number, number>()
  const at = new Map<string, { x: number; y: number }>()
  for (const id of ids) {
    const col = column.get(id)!
    const row = rows.get(col) ?? 0
    rows.set(col, row + 1)
    at.set(id, { x: col * GRID_X, y: row * GRID_Y })
  }

  return at
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

// Sets what fl0 owns: id, version, positions (kept for nodes the canvas already had) and format, the current one, since that is what the model is asked for.
export function shapeDraft(raw: Record<string, unknown>, base: Record<string, unknown> | undefined, savedIds: string[]): Record<string, unknown> {
  const id = base && typeof base.id === "string" ? base.id : freeId(String(raw.id ?? raw.name ?? ""), savedIds)
  const version = base && typeof base.version === "number" ? base.version : 0
  const format = FLOW_FORMAT
  if (!Array.isArray(raw.nodes)) return { ...raw, id, version, format }

  const nodes = raw.nodes.filter(isObject)
  const edges = Array.isArray(raw.edges) ? raw.edges.filter(isObject) : []
  const kept = new Map((Array.isArray(base?.nodes) ? base.nodes.filter(isObject) : []).map(n => [n.id, n]))
  const grid = layOut(nodes, edges)
  const placed = raw.nodes.map(n => {
    if (!isObject(n)) return n
    const old = kept.get(n.id)
    const pos = old && typeof old.x === "number" && typeof old.y === "number" ? { x: old.x, y: old.y } : grid.get(String(n.id))

    return { ...n, ...pos }
  })

  return { ...raw, id, version, format, nodes: placed }
}

// A draft's edges that leave a node with several ports without naming one: the default port would be a silent guess, so Claude is asked.
export function unportedEdges(draft: Record<string, unknown>): Issue[] {
  if (!Array.isArray(draft.nodes) || !Array.isArray(draft.edges)) return []
  const sources = new Map(draft.nodes.filter(isObject).map(n => [n.id, n]))

  return draft.edges.filter(isObject).flatMap(edge => {
    const source = sources.get(nodeAt(edge.from))
    const type = source?.type
    const ports = typeof type === "string" && type in PORTS ? portsOf(source as unknown as PortSource) : []
    if ((isObject(edge.from) && edge.from.port !== undefined) || ports.length < 2) return []

    return [{ path: `edges.${edge.id}.from.port`, message: `edge ${edge.id} leaves a ${type} without a port: set its from.port to ${ports.map(p => p.id).join(" or ")}` }]
  })
}

// ---- The conversation

export type Emit = (event: FlowSuggestEvent) => void

// Questions so far are Claude's replies since the last Flow it built, so a refinement may ask again.
function questionsLeft(req: FlowRequest): number {
  if (req.flow !== undefined) return 1
  const replies = req.turns.filter(t => t.role === "assistant").length

  return Math.max(0, FLOW_QUESTIONS - replies)
}

// Runs one request to its end: every path closes with `done` or `error`, and nothing is written anywhere.
export async function generateFlow(req: FlowRequest, ctx: FlowSuggestContext, claude: FlowSuggestFn, signal: AbortSignal, emit: Emit): Promise<void> {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), FLOW_SUGGEST_TIMEOUT_MS)
  const stop = () => deadline.abort()
  signal.addEventListener("abort", stop, { once: true })
  const step = (id: string, label: string, status: "running" | "done" | "failed", detail?: string) =>
    emit({ type: "step", id, label, status, ...(detail !== undefined && { detail }) })

  try {
    step("read", "Reading what this fl0 has", "running")
    const system = flowSystemPrompt(ctx)
    const adapters = Object.keys(ctx.catalog).length
    step("read", "Reading what this fl0 has", "done", `${adapters} adapter${adapters === 1 ? "" : "s"}, ${ctx.skills.length} skill${ctx.skills.length === 1 ? "" : "s"}`)

    const base = isObject(req.flow) ? req.flow : undefined
    const skills = ctx.skills.map(s => s.name)
    let canAsk = questionsLeft(req)
    let prompt = flowUserPrompt(req, canAsk)
    let spent = 0
    let last: { flow: Record<string, unknown>; issues: Issue[]; summary: string } | undefined

    for (let round = 0; ; round++) {
      const callStep = round === 0 ? { id: "draft", label: "Drafting the Flow" } : { id: `fix-${round}`, label: `Fixing ${plural(last?.issues.length ?? 1, "issue")}` }
      const roundDetail = round === 0 ? undefined : `round ${round} of ${FLOW_REPAIR_ROUNDS}`
      step(callStep.id, callStep.label, "running", roundDetail)

      const prose = proseStream(text => emit({ type: "text", text }), round === 0 ? "" : "\n\n")
      let text: string
      try {
        const result = await claude({ system, prompt, model: req.model, budgetUsd: FLOW_SUGGEST_BUDGET_USD - spent, signal: deadline.signal, onText: d => prose.push(d) })
        text = result.text
        spent += result.costUsd
      } catch (err) {
        step(callStep.id, callStep.label, "failed", roundDetail)
        if (signal.aborted) return
        const message = deadline.signal.aborted
          ? `Claude took longer than ${FLOW_SUGGEST_TIMEOUT_MS / 60_000} minutes`
          : err instanceof SuggestError ? err.message : "Claude couldn't be reached"
        // A repair that can't finish still leaves a draft worth showing, with what is wrong with it.
        if (last) return finish(emit, last)
        emit({ type: "error", message })

        return
      }

      const read = parseFlowAnswer(text)
      if (read.ok) prose.finish(read.prose)
      let issues: Issue[]
      let draft: unknown = last?.flow

      if (!read.ok) {
        issues = [{ path: "", message: `${read.error}; answer with prose, then one \`\`\`json block` }]
      } else if (read.answer.kind === "question" && canAsk > 0) {
        step(callStep.id, callStep.label, "done", "a question first")
        emit({ type: "question", id: `q-${req.turns.length}`, text: read.answer.question, ...(read.answer.choices?.length && { choices: read.answer.choices }) })
        emit({ type: "done" })

        return
      } else if (read.answer.kind === "question") {
        issues = [{ path: "", message: "you may not ask anything more: build the Flow now, and say what you assumed" }]
      } else {
        step(callStep.id, callStep.label, "done", roundDetail)
        const checkId = round === 0 ? "check" : `check-${round}`
        step(checkId, "Checking the Flow", "running")
        const shaped = shapeDraft(read.answer.flow, base, ctx.savedIds)
        draft = shaped
        const result = validateFlow(shaped, { skills, adapters: ctx.adapters, outputs: ctx.catalog })
        const unported = unportedEdges(shaped)
        if (result.ok && unported.length === 0) {
          step(checkId, "Checking the Flow", "done", "valid")

          return finish(emit, { flow: result.flow, issues: [], summary: read.answer.summary })
        }
        issues = [...(result.ok ? [] : result.issues), ...unported]
        step(checkId, "Checking the Flow", "failed", plural(issues.length, "issue"))
        last = { flow: draft as Record<string, unknown>, issues, summary: read.answer.summary }
      }

      if (!read.ok || read.answer.kind === "question") step(callStep.id, callStep.label, "failed", read.ok ? "asked again" : "answer unreadable")
      canAsk = 0
      const outOfRounds = round >= FLOW_REPAIR_ROUNDS || FLOW_SUGGEST_BUDGET_USD - spent < MIN_ROUND_USD
      if (outOfRounds) {
        if (last) return finish(emit, last)
        emit({ type: "error", message: "Claude didn't produce a Flow that could be read; try describing it again" })

        return
      }
      prompt = draft === undefined ? `${flowUserPrompt(req, 0)}\n\nYour last answer couldn't be used: ${issues[0]!.message}.` : repairPrompt(req, draft, issues)
      if (last) last = { ...last, issues }
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", stop)
  }
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`

// A Flow that failed validation goes out as it was drafted, so the canvas can show it with its issues.
function finish(emit: Emit, result: { flow: unknown; issues: Issue[]; summary: string }): void {
  emit({ type: "flow", flow: result.flow as Flow, issues: result.issues, summary: result.summary })
  emit({ type: "done" })
}

// Checks what the shared schema leaves to the server: the draft on the canvas must be a JSON object of bounded size.
export function checkFlowRequest(body: unknown): { ok: true; req: FlowRequest } | { ok: false; error: string } {
  const parsed = FlowSuggestRequest.safeParse(body)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!

    return { ok: false, error: issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message }
  }
  const req = parsed.data
  if (req.turns.at(-1)!.role !== "user") return { ok: false, error: "turns: the last turn must be the person's" }
  if (req.flow !== undefined && !isObject(req.flow)) return { ok: false, error: "flow: must be a Flow object" }
  if (req.flow !== undefined && JSON.stringify(req.flow).length > FLOW_SUGGEST_LIMITS.flow) return { ok: false, error: `flow: longer than ${FLOW_SUGGEST_LIMITS.flow} characters` }

  return { ok: true, req }
}
