import { endsInLiteral, isBranchRef, isItemRef, isKnownRef, outputSchemaOf, RUN_FIELDS, RUN_SOURCE, TEMPLATE_ROOTS, triggerSchemaOf, upstreamOf, type Flow, type FlowNode, type JsonSchema, type OutputCatalog, type SubflowOutput, type TemplateRoot } from "@fl0/graph"

// `more` means the suggestion has fields of its own, so picking it goes on to a "." rather than closing the template.
export type Suggestion = { label: string; detail?: string; info?: string; more: boolean }

// `from` is where in the path the part being typed starts: what the suggestions replace.
export type Suggestions = { from: number; options: Suggestion[] }

// `nodes` names the nodes a reference may read when they aren't those upstream of `nodeId`, as on an edge.
// `output` is set where `output` reads what an edge's source finished with, as in its `when`; its schema is undefined when the source declares none.
// `item` is set where a subflow's input reads {{item}} and {{index}}, with the item's schema when its list declares one.
// `branch` is set for the worktree's branch, named before any node runs, so it reads only the trigger and the run's id.
export type TemplateContext = {
  flow: Flow
  nodeId: string
  catalog?: OutputCatalog
  nodes?: readonly string[]
  output?: { schema: JsonSchema | undefined }
  item?: { schema: JsonSchema | undefined }
  branch?: boolean
  // Each Subflow's declared outputs by its id, from /api/flows, so a subflow Node's output offers them.
  subflowOutputs?: SubflowOutputs
}

export type SubflowOutputs = Readonly<Record<string, readonly SubflowOutput[]>>

// An output's value is read once the Subflow's Run has finished, so every Node is readable.
export function outputValueContext(flow: Flow, catalog: OutputCatalog | undefined, subflowOutputs: SubflowOutputs | undefined): TemplateContext {
  return { flow, nodeId: "", catalog, subflowOutputs, nodes: flow.nodes.map(n => n.id) }
}

// A node's output schema; a subflow Node's is the object its Subflow's declared outputs make (ADR 0031),
// or with `each` a list of child results holding that object, inside `{ items, failed, succeeded }` with toleratedFailures.
export function outputSchemaIn({ catalog, subflowOutputs }: Pick<TemplateContext, "catalog" | "subflowOutputs">, node: FlowNode): JsonSchema | undefined {
  const declared = node.type === "subflow" ? subflowOutputs?.[node.flow] : undefined
  if (!declared || node.type !== "subflow") return outputSchemaOf(node, catalog)

  const declaredSchema: JsonSchema = {
    type: "object",
    properties: Object.fromEntries(declared.map(o => [o.key, { type: o.type, ...(o.description && { description: o.description }) }])),
  }
  if (node.each === undefined) return declaredSchema

  // The engine returns each child's result, so the declared outputs sit one level down, under `output`.
  const child = { runId: { type: "string" }, status: { type: "string" }, output: declaredSchema }
  if (node.toleratedFailures === undefined) return { type: "array", items: { type: "object", properties: child } }

  // Only with toleratedFailures may an entry be a failed child, which carries why instead of an output.
  const entry: JsonSchema = { type: "object", properties: { ...child, failure: { type: "string" } } }

  return { type: "object", properties: { items: { type: "array", items: entry }, failed: { type: "number" }, succeeded: { type: "number" } } }
}

// The path a parent reads one of a subflow Node's declared outputs at, as `outputSchemaIn` shapes its output.
export function returnPath(node: Extract<FlowNode, { type: "subflow" }>, key: string): string {
  if (node.each === undefined) return `nodes.${node.id}.output.${key}`

  return node.toleratedFailures === undefined ? `nodes.${node.id}.output[i].output.${key}` : `nodes.${node.id}.output.items[i].output.${key}`
}

// An edge's `when` is weighed once its source has finished, so it reads the source and what ran before it; the Run's error edge can follow any node.
export function edgeReads(flow: Flow, from: string): string[] {
  if (from === RUN_SOURCE) return flow.nodes.map(n => n.id)
  const before = new Set(upstreamOf(flow, from).map(n => n.id))

  return flow.nodes.filter(n => n.id === from || before.has(n.id)).map(n => n.id)
}

// The path typed so far inside an unclosed {{ before the cursor, or undefined when the cursor isn't in one.
export function openTemplate(before: string): string | undefined {
  const start = before.lastIndexOf("{{")
  if (start < 0 || before.includes("}}", start)) return undefined
  const path = before.slice(start + 2).trimStart()

  return /^[\w.-]*$/.test(path) ? path : undefined
}

// The names of the bare path a JSONata expression has typed up to the cursor, the last one being typed; undefined in a literal, after `$` or a predicate, or past an unknown root.
export function openExpression(before: string, roots: readonly string[] = TEMPLATE_ROOTS): string[] | undefined {
  if (endsInLiteral(before)) return undefined
  const m = /((?:(?:[A-Za-z_]\w*|`[^`]+`)\s*\.\s*)*)(\w*)$/.exec(before)!
  if (/[\w$.`\]]$/.test(before.slice(0, m.index))) return undefined

  // Backticks quote a name whole, so a dot inside one doesn't split it.
  const names = [...m[1]!.matchAll(/[A-Za-z_]\w*|`([^`]+)`/g)].map(n => n[1] ?? n[0])
  if (names.length && !roots.includes(names[0]!)) return undefined

  return [...names, m[2]!]
}

// JSONata reads a name with a dash, as a node id may have, or one of its own words, only in backticks.
export function quoteName(name: string): string {
  return /^[A-Za-z_]\w*$/.test(name) && !JSONATA_WORDS.has(name) ? name : `\`${name}\``
}

const JSONATA_WORDS = new Set(["and", "or", "in", "true", "false", "null", "function"])

const ROOT_ABOUT: Record<TemplateRoot, Omit<Suggestion, "label" | "more">> = {
  trigger: { detail: "payload", info: "What started this Run" },
  nodes: { detail: "upstream", info: "The output of a node that ran before this one" },
  run: { detail: "run", info: "This Run's id and branch" },
}

export const ROOTS: Suggestion[] = TEMPLATE_ROOTS.map(label => ({ label, ...ROOT_ABOUT[label], more: true }))
const OUTPUT_ROOT: Suggestion = { label: "output", detail: "source", info: "What this edge's source node finished with", more: true }

const BRANCH_RUN: JsonSchema = { type: "object", properties: { id: (RUN_FIELDS.properties as Record<string, JsonSchema>).id } }

// What a reference in this box can start with.
function rootsIn({ output, item, branch }: TemplateContext): Suggestion[] {
  if (branch) return ROOTS.filter(r => r.label !== "nodes").map(r => (r.label === "run" ? { ...r, info: "This Run's id" } : r))

  return [
    ...ROOTS,
    ...(output ? [OUTPUT_ROOT] : []),
    ...(item ? [
      { label: "item", detail: typeOf(item.schema) ?? "each", info: "The item of the list this child Run is for", more: hasFields(item.schema) },
      { label: "index", detail: "integer", info: "The item's place in the list, from 0", more: false },
    ] : []),
  ]
}

// Whether a {{ref}} can be filled in where this box is read.
export function isKnownIn(context: TemplateContext, ref: string, nodeIds: ReadonlySet<string>): boolean {
  if (context.branch) return isBranchRef(ref)

  return isKnownRef(ref, nodeIds) || (!!context.item && isItemRef(ref))
}

// What a subflow's input can read: with `each`, the item too, whose fields are known when `each` is a plain path to a list that declares them.
export function inputContext(context: TemplateContext, each: string | undefined): TemplateContext {
  if (each === undefined) return context
  const names = openExpression(each.trim())
  const plain = names && names.length > 1 && /^[\w.`\s-]+$/.test(each)

  return { ...context, item: { schema: plain ? itemsOf(schemaAt(context, names)) : undefined } }
}

// What a store Node's undo args read: an undo runs after its Node, so the Node's own output too.
export function undoContext(context: TemplateContext): TemplateContext {
  return { ...context, nodes: edgeReads(context.flow, context.nodeId) }
}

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

// What may follow `path` (everything up to its last dot, or all but the last of its names) for the node being edited.
export function suggest(context: TemplateContext, path: string | string[]): Suggestions {
  const { flow, nodeId, catalog, nodes } = context
  const parts = typeof path === "string" ? path.split(".") : path
  const from = typeof path === "string" ? path.length - parts.at(-1)!.length : 0
  const [root, ...rest] = parts.slice(0, -1)

  return { from, options: root === undefined ? rootsIn(context) : below(root, rest) }

  function below(root: string, rest: string[]): Suggestion[] {
    if (root !== "nodes") return fieldsAt(schemaAt(context, [root, ...rest]), [])
    if (context.branch) return []

    const [id, key] = rest
    if (id === undefined) {
      const readable = nodes ? flow.nodes.filter(n => nodes.includes(n.id)) : upstreamOf(flow, nodeId)

      return readable.map(n => ({ label: n.id, detail: n.type, info: `${n.label || n.id} · ${n.type} node`, more: true }))
    }

    const node = flow.nodes.find(n => n.id === id)
    if (!node) return []
    if (key !== undefined) return fieldsAt(schemaAt(context, [root, ...rest]), [])
    const schema = outputSchemaIn(context, node)

    return [{ label: "output", detail: typeOf(schema), info: infoOf(typeOf(schema), `What ${node.label || node.id} finished with`), more: hasFields(schema) }]
  }
}

// The schema of what a reference's names lead to; undefined where nothing declares it.
function schemaAt(context: TemplateContext, [root, ...rest]: string[]): JsonSchema | undefined {
  const { flow, catalog, output, item, branch } = context
  switch (root) {
    case "output": return walk(output?.schema, rest)
    case "item": return walk(item?.schema, rest)
    case "run": return walk(branch ? BRANCH_RUN : RUN_FIELDS, rest)
    // Any trigger can start the Run, so {{trigger.…}} offers the fields of every adapter trigger's payload.
    case "trigger": return walk({ anyOf: flow.nodes.flatMap(n => triggerSchemaOf(n, catalog) ?? []) }, rest)
    case "nodes": {
      const [id, key, ...inside] = rest
      const node = flow.nodes.find(n => n.id === id)

      return node && key === "output" ? walk(outputSchemaIn(context, node), inside) : undefined
    }
    default: return undefined
  }
}

const walk = (schema: JsonSchema | undefined, path: string[]) => path.reduce<JsonSchema | undefined>((at, key) => propertiesOf(at)[key], schema)

// The schema of a list's items, through a nullable list's members.
function itemsOf(schema: JsonSchema | undefined): JsonSchema | undefined {
  if (!schema) return undefined
  if (schema.items && typeof schema.items === "object") return schema.items as JsonSchema

  return [schema.anyOf, schema.oneOf].flatMap(m => (Array.isArray(m) ? m as JsonSchema[] : [])).map(itemsOf).find(Boolean)
}

// The fields of the object at `path` inside `schema`; none where the schema doesn't say.
export function fieldsAt(schema: JsonSchema | undefined, path: string[]): Suggestion[] {
  return Object.entries(propertiesOf(walk(schema, path))).map(([label, s]) => ({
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
