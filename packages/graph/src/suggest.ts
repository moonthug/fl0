import { z } from "zod"
import { outputSchemaOf, triggerSchemaOf, upstreamOf, type JsonSchema, type OutputCatalog } from "./references.ts"
import type { Flow, FlowNode } from "./schema.ts"

// The current Claude models, for an agent node's Model select and for suggestions; the server accepts no other.
export const CLAUDE_MODELS = ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] as const
export type ClaudeModel = (typeof CLAUDE_MODELS)[number]
export const DEFAULT_SUGGEST_MODEL: ClaudeModel = "claude-sonnet-5-5"

// What kind of value a field holds decides the rules Claude is given and how its answer is read.
export type SuggestKind = "prompt" | "command" | "script" | "expression" | "rubric" | "question"

const SUGGEST_FIELDS: Partial<Record<FlowNode["type"], Record<string, SuggestKind>>> = {
  agent: { prompt: "prompt" },
  script: { script: "script", cmd: "command" },
  gate: { script: "script", cmd: "command" },
  decision: { expr: "expression", rubric: "rubric" },
  human: { question: "question" },
}

// The kind of suggestion a node's field takes, or undefined when Claude isn't offered for it.
export function suggestKindOf(type: FlowNode["type"], key: string): SuggestKind | undefined {
  return SUGGEST_FIELDS[type]?.[key]
}

export const SUGGEST_LIMITS = { instruction: 2000, value: 20_000, context: 60_000 }

const NodeSummary = z.object({ id: z.string(), type: z.string(), label: z.string() })

export const SuggestContext = z.object({
  flow: z.object({ name: z.string() }),
  node: NodeSummary.extend({ settings: z.record(z.string(), z.unknown()) }),
  upstream: z.array(NodeSummary.extend({ output: z.unknown().optional() })),
  trigger: z.unknown().optional(),
})
export type SuggestContext = z.infer<typeof SuggestContext>

export const SuggestRequest = z.object({
  field: z.object({ type: z.string(), key: z.string() }),
  instruction: z.string().max(SUGGEST_LIMITS.instruction, `the instruction is longer than ${SUGGEST_LIMITS.instruction} characters`).default(""),
  model: z.enum(CLAUDE_MODELS, { error: `the model must be one of ${CLAUDE_MODELS.join(", ")}` }),
  value: z.union([z.string(), z.array(z.string())]).default(""),
  context: SuggestContext,
}).superRefine((req, ctx) => {
  if (!suggestKindOf(req.field.type as FlowNode["type"], req.field.key)) ctx.addIssue({ code: "custom", path: ["field"], message: `${req.field.type}.${req.field.key} doesn't take suggestions` })
  if (JSON.stringify(req.value).length > SUGGEST_LIMITS.value) ctx.addIssue({ code: "custom", path: ["value"], message: `the current value is longer than ${SUGGEST_LIMITS.value} characters` })
  if (JSON.stringify(req.context).length > SUGGEST_LIMITS.context) ctx.addIssue({ code: "custom", path: ["context"], message: `the Flow context is longer than ${SUGGEST_LIMITS.context} characters` })
  if (!req.instruction.trim() && !hasValue(req.value)) ctx.addIssue({ code: "custom", path: ["instruction"], message: "say what the node should do, or fill the field in first" })
})
export type SuggestRequest = z.input<typeof SuggestRequest>

export const hasValue = (value: string | string[]) => (Array.isArray(value) ? value.some(v => v.trim()) : value.trim() !== "")

// Canvas-only and identity keys say nothing about what the node does.
const NOT_SETTINGS = new Set(["id", "label", "type", "x", "y"])

// What Claude needs to know about the Flow around a node: the node itself, what ran before it, and the trigger's payload.
export function suggestContext(flow: Flow, nodeId: string, field: string, catalog: OutputCatalog = {}): SuggestContext {
  const node = flow.nodes.find(n => n.id === nodeId)
  if (!node) throw new Error(`no node "${nodeId}" in the Flow`)
  const settings = Object.fromEntries(Object.entries(node).filter(([k]) => !NOT_SETTINGS.has(k) && k !== field))
  const trigger = flow.nodes.map(n => triggerSchemaOf(n, catalog)).find((s): s is JsonSchema => s !== undefined)

  return {
    flow: { name: flow.name },
    node: { id: node.id, type: node.type, label: node.label, settings },
    upstream: upstreamOf(flow, nodeId).map(n => ({ id: n.id, type: n.type, label: n.label, output: outputSchemaOf(n, catalog) })),
    ...(trigger && { trigger }),
  }
}
