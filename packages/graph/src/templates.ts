import type { FlowNode, HumanOptions, NodeType } from "./schema.ts"

type NodeOf<T extends NodeType> = Extract<FlowNode, { type: T }>

// Every node field the engine fills in with {{…}}: the engine reads them through templateOf, and validation, a Run's recorded input and the canvas go by this list too.
export const TEMPLATE_FIELDS = {
  trigger: [],
  agent: ["prompt", "model"],
  script: ["script", "cmd"],
  gate: ["script", "cmd"],
  decision: ["rubric"],
  store: ["args"],
  human: ["question", "options", "channels"],
  subflow: ["input"],
  end: ["reason"],
} as const satisfies { [T in NodeType]: readonly (keyof NodeOf<T>)[] }

// The worktree's branch and base are the templates outside a node.
export const WORKSPACE_TEMPLATE_FIELDS = ["branch", "base"] as const

export type TemplateField<T extends NodeType> = (typeof TEMPLATE_FIELDS)[T][number]

// Reads a field to fill in; one that isn't on the list doesn't compile.
export function templateOf<N extends FlowNode, K extends TemplateField<N["type"]> & keyof N>(node: N, field: K): N[K] {
  return node[field]
}

export function isTemplateField(type: NodeType, field: string): boolean {
  return (TEMPLATE_FIELDS[type] as readonly string[]).includes(field)
}

// Keys inside a template field that the engine reads as they are: what kind of answer or channel it is, and the name a form's answer is keyed by.
const LITERAL_KEYS: Record<string, readonly string[]> = { options: ["kind", "name"], channels: ["type"] }

// A node's template texts by path, such as "args.key" or "options.fields.0.label".
export function templatesOf(node: FlowNode): Record<string, string> {
  // Only a judge reads the rubric.
  if (node.type === "decision" && node.mode !== "judge") return {}

  return Object.fromEntries(TEMPLATE_FIELDS[node.type].flatMap(field => textsAt((node as Record<string, unknown>)[field], field, LITERAL_KEYS[field] ?? [])))
}

// A store node's undo args by path, such as "undo.args.number"; kept apart from templatesOf as they render when the undo runs, not when the node does.
export function undoTemplatesOf(node: FlowNode): Record<string, string> {
  return node.type === "store" && node.undo ? Object.fromEntries(textsAt(node.undo.args, "undo.args", [])) : {}
}

function textsAt(value: unknown, path: string, literal: readonly string[]): [string, string][] {
  if (typeof value === "string") return [[path, value]]
  if (!value || typeof value !== "object") return []

  return Object.entries(value).flatMap(([key, v]) => (literal.includes(key) ? [] : textsAt(v, `${path}.${key}`, literal)))
}

const TEMPLATE = /\{\{\s*([^}]+?)\s*\}\}/g

export function templateRefs(text: string): string[] {
  return templateSpans(text).map(s => s.ref)
}

// Where each {{…}} sits in the text, for an editor to mark them.
export function templateSpans(text: string): { from: number; to: number; ref: string }[] {
  return [...text.matchAll(TEMPLATE)].map(m => ({ from: m.index, to: m.index + m[0].length, ref: m[1]! }))
}

export function renderTemplate(text: string, context: Record<string, unknown>): string {
  return text.replace(TEMPLATE, (_, path: string) => {
    const value = path.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], context)

    return value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value)
  })
}

// Field names aren't rendered as they key the answer; empty or repeated choices are dropped so no blank or doubled button shows.
export function renderOptions(options: HumanOptions | undefined, context: Record<string, unknown>): HumanOptions | undefined {
  if (!options) return undefined
  const render = (choices: string[] | string) =>
    typeof choices === "string" ? listOf(choices, context) : [...new Set(choices.map(c => renderTemplate(c, context)))].filter(Boolean)

  return options.kind !== "form"
    ? { kind: options.kind, choices: render(options.choices) }
    : { kind: "form", fields: options.fields.map(f => renderField(f, context, render)) }
}

// A choice field's value that renders to none of its choices is dropped, so a bad default never shows.
function renderField(field: FormField, context: Record<string, unknown>, render: (choices: string[] | string) => string[]): FormField {
  const { value, ...rest } = field
  const choices = field.choices && render(field.choices)
  const rendered = value === undefined ? undefined : renderTemplate(value, context)
  const kept = rendered !== undefined && (!choices || choices.includes(rendered))

  return { ...rest, label: renderTemplate(field.label, context), ...(choices && { choices }), ...(kept && { value: rendered }) }
}

type FormField = Extract<HumanOptions, { kind: "form" }>["fields"][number]

// A whole template that names a list of text renders to it, deduplicated; anything else to no choices, which fails the node.
function listOf(template: string, context: Record<string, unknown>): string[] {
  const path = template.slice(2, -2).trim()
  const value = path.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], context)

  return Array.isArray(value) && value.every(v => typeof v === "string") ? [...new Set(value)].filter(Boolean) : []
}
