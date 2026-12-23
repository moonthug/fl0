import { maskDeep, renderTemplate, SECRET, snakeUpper, templateSpans, type FlowNode } from "@fl0/graph"
import type { TemplateData } from "./executor.ts"
import { commitsAsSomeone, draftCommitEnv, identityEnv } from "./git-env.ts"
import { nodeEnv } from "./node-env.ts"

// One template field as an attempt was given it: the template, what it filled in to, and each {{ref}} with its value, so the canvas can trace values.
export type InputField = { template: string; value: string; refs: { ref: string; value: string }[] }

// What an attempt was given (ADR 0025): its template fields filled in, its settings, and the names, never values, of the env it ran with.
export type NodeInput = { fields: Record<string, InputField>; settings?: Record<string, unknown>; env?: string[] }

// The names the command executor adds for a script or gate, on top of what an agent gets too.
const COMMAND_ENV = ["FL0_RUN_ID", "FORCE_COLOR"]
// A subflow run once per item fills these in for each child Run, so one record can't hold their values.
const PER_ITEM = new Set(["item", "index"])

// The attempt's input from the Node's config and the Run's data as they stand, masked as it is written; undefined for a Node with nothing to record.
export function nodeInput(node: FlowNode, data: TemplateData, mask: (text: string) => string, workspace?: string): NodeInput | undefined {
  const templates = templatesOf(node)
  // Masked before filling in, so a value under a secret's name, or inside an object a ref names, is hidden though the masker doesn't know it.
  const context = maskData(data, mask) as Record<string, unknown>
  const keep = node.type === "subflow" && node.each !== undefined ? (ref: string) => PER_ITEM.has(ref.split(".")[0]!) : () => false
  const fields = Object.fromEntries(Object.entries(templates).map(([name, template]) => [name, fill(name, template, context, keep, mask)]))
  // JSONata, not a template: recorded as written.
  if (node.type === "decision" && node.mode === "expr" && node.expr !== undefined) fields.expr = { template: node.expr, value: node.expr, refs: [] }

  const settings = defined({ ...settingsOf(node), maxAttempts: "retry" in node ? node.retry?.maxAttempts : undefined, workspace })
  const env = envNames(node)
  if (!Object.keys(fields).length && !Object.keys(settings).length && !env) return undefined

  return maskDeep({ fields, ...(Object.keys(settings).length && { settings }), ...(env && { env }) }, mask)
}

// Refs keep() picks are left as written, and aren't listed, as their values aren't known here.
// A field named as a secret, such as a Store's `password` arg, is masked whole; a ref's value is masked wherever the filled-in field masks it, as after `PASSWORD=`.
function fill(name: string, template: string, context: Record<string, unknown>, keep: (ref: string) => boolean, mask: (text: string) => string): InputField {
  const spans = templateSpans(template)
  let raw = ""
  let from = 0
  for (const span of spans) {
    const text = template.slice(span.from, span.to)
    raw += template.slice(from, span.from) + (keep(span.ref) ? text : renderTemplate(text, context))
    from = span.to
  }
  raw += template.slice(from)
  const refs = [...new Set(spans.map(s => s.ref).filter(ref => !keep(ref)))].map(ref => ({ ref, value: mask(renderTemplate(`{{${ref}}}`, context)) }))
  if (isSecret(name.split(".").at(-1)!)) return { template: spans.length ? template : "****", value: "****", refs: refs.map(r => ({ ...r, value: "****" })) }

  const value = mask(raw)

  return { template, value, refs: refs.map(r => (r.value && raw.includes(r.value) && !value.includes(r.value) ? { ...r, value: "****" } : r)) }
}

const isSecret = (key: string) => SECRET.test(snakeUpper(key))

// The Run's data with every string masked, and any value under a secret's name hidden, be it text, a number or a list; objects are looked into.
function maskData(value: unknown, mask: (text: string) => string): unknown {
  if (typeof value === "string") return mask(value)
  if (Array.isArray(value)) return value.map(v => maskData(v, mask))
  if (!value || typeof value !== "object") return value

  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, isSecret(k) && (typeof v !== "object" || v === null || Array.isArray(v)) ? "****" : maskData(v, mask)]))
}

// The env names a process Node is given, as nodeEnv(), the git config draftCommitEnv() adds, the App's identity, and a command's own.
function envNames(node: FlowNode): string[] | undefined {
  if (node.type !== "agent" && node.type !== "script" && node.type !== "gate") return undefined
  const identity = commitsAsSomeone() ? Object.keys(identityEnv({ name: "", email: "" })!) : []

  return [...new Set([...Object.keys(nodeEnv()), ...Object.keys(draftCommitEnv()), ...identity, ...(node.type === "agent" ? providerEnv(node) : COMMAND_ENV)])].sort()
}

// What the ChatGPT provider adds: CODEX_HOME always, and CODEX_API_KEY when there is a key to give it.
function providerEnv(node: Extract<FlowNode, { type: "agent" }>): string[] {
  if (node.provider !== "chatgpt") return []

  return ["CODEX_HOME", ...(process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY ? ["CODEX_API_KEY"] : [])]
}

// Every field of a Node that takes {{…}} templates, by a name the canvas can show.
function templatesOf(node: FlowNode): Record<string, string> {
  switch (node.type) {
    case "agent":
      return { prompt: node.prompt, ...(node.model?.includes("{{") && { model: node.model }) }
    case "script":
    case "gate":
      return Object.fromEntries(node.cmd.map((part, i) => [`cmd.${i}`, part]))
    case "store":
      return Object.fromEntries(Object.entries(node.args).map(([k, v]) => [`args.${k}`, v]))
    case "human":
      return { question: node.question, ...optionTemplates(node.options), ...Object.fromEntries(node.channels.flatMap((c, i) => Object.entries(c).filter(([k]) => k !== "type").map(([k, v]) => [`channels.${i}.${k}`, v]))) }
    case "decision":
      return node.mode === "judge" && node.rubric !== undefined ? { rubric: node.rubric } : {}
    case "subflow":
      return Object.fromEntries(Object.entries(node.input ?? {}).map(([k, v]) => [`input.${k}`, v]))
    case "end":
      return node.reason === undefined ? {} : { reason: node.reason }
    default:
      return {}
  }
}

// A Human's choices and form labels, which are filled in as the question is; a pick's choices may be one whole template naming a list.
function optionTemplates(options: Extract<FlowNode, { type: "human" }>["options"]): Record<string, string> {
  if (!options) return {}
  const list = (prefix: string, choices: string[] = []) => Object.fromEntries(choices.map((c, i) => [`${prefix}.${i}`, c]))
  if (options.kind !== "form") return typeof options.choices === "string" ? { "options.choices": options.choices } : list("options.choices", options.choices)

  return Object.assign({}, ...options.fields.map((f, i) => ({ [`options.fields.${i}.label`]: f.label, ...list(`options.fields.${i}.choices`, f.choices) })))
}

function settingsOf(node: FlowNode): Record<string, unknown> {
  if (node.type !== "agent") return {}
  const { model, tools, skills, budgetUsd, provider, maxTurns, session } = node

  return { model, tools, skills, budgetUsd, provider, maxTurns, session }
}

const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
