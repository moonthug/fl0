import { isItemRef, maskDeep, renderTemplate, SECRET, snakeUpper, templatesOf, templateSpans, type FlowNode } from "@fl0/graph"
import type { TemplateData } from "./executor.ts"
import { commitsAsSomeone, draftCommitEnv, identityEnv } from "./git-env.ts"
import { nodeEnv } from "./node-env.ts"

// One template field as an attempt was given it: the template, what it filled in to, and each {{ref}} with its value, so the canvas can trace values.
export type InputField = { template: string; value: string; refs: { ref: string; value: string }[] }

// What an attempt was given (ADR 0025): its template fields filled in, its settings, the names, never values, of the env fl0 set for it, and how many more it took from the server's environment.
export type NodeInput = { fields: Record<string, InputField>; settings?: Record<string, unknown>; env?: string[]; inherited?: number }

// The names the command executor adds for a script or gate, on top of what an agent gets too.
const COMMAND_ENV = ["FL0_RUN_ID", "FORCE_COLOR"]

// The attempt's input from the Node's config and the Run's data as they stand, masked as it is written; undefined for a Node with nothing to record.
export function nodeInput(node: FlowNode, data: TemplateData, mask: (text: string) => string, workspace?: string, base: NodeJS.ProcessEnv = process.env): NodeInput | undefined {
  const templates = templatesOf(node)
  // A model picked by name is a setting, which settingsOf records; a templated one is a field too, so its value traces to its refs.
  if (!templates.model?.includes("{{")) delete templates.model
  // Masked before filling in, so a value under a secret's name, or inside an object a ref names, is hidden though the masker doesn't know it.
  const context = maskData(data, mask) as Record<string, unknown>
  // A subflow run once per item fills these in for each child Run, so one record can't hold their values.
  const keep = node.type === "subflow" && node.each !== undefined ? isItemRef : () => false
  const fields = Object.fromEntries(Object.entries(templates).map(([name, template]) => [name, fill(name, template, context, keep, mask)]))
  // JSONata, not a template: recorded as written.
  if (node.type === "decision" && node.mode === "expr" && node.expr !== undefined) fields.expr = { template: node.expr, value: node.expr, refs: [] }
  if (node.type === "decision" && node.mode === "switch") for (const c of node.cases ?? []) fields[`cases.${c.id}`] = { template: c.when, value: c.when, refs: [] }

  // A templated model is recorded as the executor runs it, trimmed, and left out when empty as the default model then runs.
  const settings = defined({ ...settingsOf(node), ...(fields.model && { model: fields.model.value.trim() || undefined }), maxAttempts: "retry" in node ? node.retry?.maxAttempts : undefined, workspace })
  const rec = nodeEnvRecord(node, base)
  if (!Object.keys(fields).length && !Object.keys(settings).length && !rec) return undefined

  return maskDeep({ fields, ...(Object.keys(settings).length && { settings }), ...(rec && { env: rec.env, inherited: rec.inherited }) }, mask)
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

// The env names fl0 sets for a process Node (draftCommitEnv()'s git config, the App's identity, the provider's or the command's own), and a count of the rest it takes from nodeEnv(), whose names would only bury fl0's.
function nodeEnvRecord(node: FlowNode, base: NodeJS.ProcessEnv): { env: string[]; inherited: number } | undefined {
  if (node.type !== "agent" && node.type !== "script" && node.type !== "gate") return undefined
  const identity = commitsAsSomeone() ? Object.keys(identityEnv({ name: "", email: "" })!) : []
  // draftCommitEnv() copies the server's GIT_CONFIG_* pairs before adding fl0's: a copied pair stays the server's, one it fills in for a missing name is fl0's.
  const copied = Number(base.GIT_CONFIG_COUNT) || 0
  const git = Object.keys(draftCommitEnv(base)).filter(name => Number(name.match(/_(\d+)$/)?.[1] ?? copied) >= copied || base[name] === undefined)
  const env = [...new Set([...git, ...identity, ...(node.type === "agent" ? providerEnv(node, base) : COMMAND_ENV)])].sort()
  const own = new Set(env)

  return { env, inherited: Object.keys(nodeEnv(base)).filter(name => !own.has(name)).length }
}

// What the ChatGPT provider adds: CODEX_HOME always, and CODEX_API_KEY when there is a key to give it.
function providerEnv(node: Extract<FlowNode, { type: "agent" }>, base: NodeJS.ProcessEnv): string[] {
  if (node.provider !== "chatgpt") return []

  return ["CODEX_HOME", ...(base.OPENAI_API_KEY || base.CODEX_API_KEY ? ["CODEX_API_KEY"] : [])]
}

function settingsOf(node: FlowNode): Record<string, unknown> {
  if (node.type !== "agent") return {}
  const { model, tools, skills, budgetUsd, provider, maxTurns, session } = node

  return { model, tools, skills, budgetUsd, provider, maxTurns, session }
}

const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
