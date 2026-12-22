import { maskDeep, renderTemplate, templateRefs, type FlowNode } from "@fl0/graph"
import type { TemplateData } from "./executor.ts"
import { nodeEnv } from "./node-env.ts"

// One template field as an attempt was given it: the template, what it filled in to, and each {{ref}} with its value, so the canvas can trace values.
export type InputField = { template: string; value: string; refs: { ref: string; value: string }[] }

// What an attempt was given (ADR 0025): its template fields filled in, its settings, and the names, never values, of the env it ran with.
export type NodeInput = { fields: Record<string, InputField>; settings?: Record<string, unknown>; env?: string[] }

// The names the engine and command executor add to a Node's env on top of nodeEnv().
const ADDED_ENV = ["FL0_RUN_ID", "FORCE_COLOR"]

// The attempt's input from the Node's config and the Run's data as they stand, masked as it is written; undefined for a Node with nothing to record.
export function nodeInput(node: FlowNode, data: TemplateData, mask: (text: string) => string, workspace?: string): NodeInput | undefined {
  const templates = templatesOf(node)
  const context = data as unknown as Record<string, unknown>
  const fields = Object.fromEntries(Object.entries(templates).map(([name, template]) => [name, fill(template, context)]))
  // JSONata, not a template: recorded as written.
  if (node.type === "decision" && node.mode === "expr" && node.expr !== undefined) fields.expr = { template: node.expr, value: node.expr, refs: [] }

  const settings = defined({ ...settingsOf(node), maxAttempts: "retry" in node ? node.retry?.maxAttempts : undefined, workspace })
  const runsProcess = node.type === "agent" || node.type === "script" || node.type === "gate"
  const env = runsProcess ? [...new Set([...Object.keys(nodeEnv()), ...ADDED_ENV])].sort() : undefined
  if (!Object.keys(fields).length && !Object.keys(settings).length && !env) return undefined

  return maskDeep({ fields, ...(Object.keys(settings).length && { settings }), ...(env && { env }) }, mask)
}

function fill(template: string, context: Record<string, unknown>): InputField {
  return { template, value: renderTemplate(template, context), refs: [...new Set(templateRefs(template))].map(ref => ({ ref, value: renderTemplate(`{{${ref}}}`, context) })) }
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
      return { question: node.question, ...Object.fromEntries(node.channels.flatMap((c, i) => Object.entries(c).filter(([k]) => k !== "type").map(([k, v]) => [`channels.${i}.${k}`, v]))) }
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

function settingsOf(node: FlowNode): Record<string, unknown> {
  if (node.type !== "agent") return {}
  const { model, tools, skills, budgetUsd, provider, maxTurns, session } = node

  return { model, tools, skills, budgetUsd, provider, maxTurns, session }
}

const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
