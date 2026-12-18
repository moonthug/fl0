import { outputSchemaOf, RUN_FIELDS, triggerSchemaOf, upstreamOf, type Flow, type JsonSchema, type OutputCatalog } from "@fl0/graph"

// `more` means the suggestion has fields of its own, so picking it goes on to a "." rather than closing the template.
export type Suggestion = { label: string; detail?: string; info?: string; more: boolean }

// `from` is where in the path the part being typed starts: what the suggestions replace.
export type Suggestions = { from: number; options: Suggestion[] }

export type TemplateContext = { flow: Flow; nodeId: string; catalog?: OutputCatalog }

// The path typed so far inside an unclosed {{ before the cursor, or undefined when the cursor isn't in one.
export function openTemplate(before: string): string | undefined {
  const start = before.lastIndexOf("{{")
  if (start < 0 || before.includes("}}", start)) return undefined
  const path = before.slice(start + 2).trimStart()

  return /^[\w.-]*$/.test(path) ? path : undefined
}

export const ROOTS: Suggestion[] = [
  { label: "trigger", detail: "payload", info: "What started this Run", more: true },
  { label: "nodes", detail: "upstream", info: "The output of a node that ran before this one", more: true },
  { label: "run", detail: "run", info: "This Run's id and branch", more: true },
]

// Typing the second "{" of "{{" closes the template, unless a "}" already follows.
export function closesBraces(before: string, after: string): boolean {
  return before.endsWith("{") && !before.endsWith("{{") && !after.startsWith("}")
}

// How many characters before and after the cursor Backspace removes when it sits in an empty {{ }}; undefined otherwise.
export function emptyTemplate(before: string, after: string): { back: number; ahead: number } | undefined {
  const open = /\{\{\s*$/.exec(before)
  const close = /^\s*\}\}/.exec(after)
  if (!open || !close) return undefined

  return { back: open[0].length, ahead: close[0].length }
}

// The "/name" being typed at the start of a line or after a space, for the skills pinned on an agent node.
export function skillQuery(before: string): { from: number; name: string } | undefined {
  const m = /(^|\s)\/([\w:-]*)$/.exec(before)
  if (!m) return undefined

  return { from: m.index + m[1]!.length, name: m[2]! }
}

// The skills pinned on the node being edited: only an agent node has any.
export function pinnedSkills({ flow, nodeId }: TemplateContext): string[] {
  const node = flow.nodes.find(n => n.id === nodeId)

  return node?.type === "agent" ? node.skills : []
}

// A suggestion's side panel: its type, then what it is.
export function infoOf(type: string | undefined, about: string | undefined): string | undefined {
  return [type, about].filter(Boolean).join(" · ") || undefined
}

// What may follow `path` (everything up to its last dot) for the node being edited.
export function suggest({ flow, nodeId, catalog = {} }: TemplateContext, path: string): Suggestions {
  const parts = path.split(".")
  const from = path.length - parts.at(-1)!.length
  const [root, ...rest] = parts.slice(0, -1)

  return { from, options: root === undefined ? ROOTS : below(root, rest) }

  function below(root: string, rest: string[]): Suggestion[] {
    if (root === "run") return fieldsAt(RUN_FIELDS, rest)
    if (root === "trigger") return fieldsAt(triggerSchema(), rest)
    if (root !== "nodes") return []

    const [id, key, ...inside] = rest
    if (id === undefined) {
      return upstreamOf(flow, nodeId).map(n => ({ label: n.id, detail: n.type, info: `${n.label || n.id} · ${n.type} node`, more: true }))
    }

    const node = flow.nodes.find(n => n.id === id)
    if (!node) return []
    const schema = outputSchemaOf(node, catalog)
    if (key === undefined) return [{ label: "output", detail: typeOf(schema), info: infoOf(typeOf(schema), `What ${node.label || node.id} finished with`), more: hasFields(schema) }]

    return key === "output" ? fieldsAt(schema, inside) : []
  }

  // Any trigger can start the Run, so {{trigger.…}} offers the fields of every adapter trigger's payload.
  function triggerSchema(): JsonSchema | undefined {
    const schemas = flow.nodes.flatMap(n => triggerSchemaOf(n, catalog) ?? [])

    return schemas.length ? { anyOf: schemas } : undefined
  }
}

// The fields of the object at `path` inside `schema`; none where the schema doesn't say.
export function fieldsAt(schema: JsonSchema | undefined, path: string[]): Suggestion[] {
  let at = schema
  for (const key of path) at = propertiesOf(at)[key]

  return Object.entries(propertiesOf(at)).map(([label, s]) => ({
    label,
    detail: typeOf(s),
    info: infoOf(typeOf(s), typeof s.description === "string" ? s.description : undefined),
    more: hasFields(s),
  }))
}

// Nullable and union types (anyOf/oneOf/allOf) offer the fields of every member.
function propertiesOf(schema: JsonSchema | undefined): Record<string, JsonSchema> {
  if (!schema) return {}
  const own = (schema.properties ?? {}) as Record<string, JsonSchema>
  const members = [schema.anyOf, schema.oneOf, schema.allOf].flatMap(m => (Array.isArray(m) ? m as JsonSchema[] : []))

  return Object.assign({}, ...members.map(propertiesOf), own)
}

const hasFields = (schema: JsonSchema | undefined) => Object.keys(propertiesOf(schema)).length > 0

function typeOf(schema: JsonSchema | undefined): string | undefined {
  if (!schema) return undefined
  if (typeof schema.type === "string") return schema.type
  if (Array.isArray(schema.type)) return schema.type.join(" | ")
  const members = [schema.anyOf, schema.oneOf].flatMap(m => (Array.isArray(m) ? m as JsonSchema[] : []))
  const types = [...new Set(members.map(typeOf).filter(Boolean))]

  return types.length ? types.join(" | ") : undefined
}
