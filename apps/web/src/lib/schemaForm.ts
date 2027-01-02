import { CLAUDE_MODELS as GRAPH_CLAUDE_MODELS, Edge, Node, FlowFields, Policy, Workspace, isTemplateField, WORKSPACE_TEMPLATE_FIELDS, type Flow, type FlowEdge, type FlowNode, type Issue, type NodeType } from "@fl0/graph"

// The parts of a Zod schema this module reads, so the web app needn't depend on zod itself.
export type Schema = {
  safeParse(value: unknown): { success: true; data?: unknown } | { success: false; error: { issues: { message: string; path?: PropertyKey[] }[] } }
  // What .describe() or .meta() set, on the schema it was called on.
  description?: string
  // Zod's metadata, where .meta({ examples }) keeps a field's examples.
  meta?(): Record<string, unknown> | undefined
}
type Def = { type: string; innerType?: Schema; element?: Schema; valueType?: Schema; entries?: Record<string, string>; shape?: Record<string, Schema> }
const def = (s: Schema) => (s as unknown as { def: Def }).def

export type FieldKind = "text" | "template" | "expression" | "number" | "enum" | "toggle" | "list" | "map" | "json" | "channels" | "inputs" | "retry" | "model" | "tools" | "cases"

export type Field = {
  key: string
  kind: FieldKind
  optional: boolean
  integer: boolean
  options: string[]
  // What an option reads as, where its value alone says too little.
  optionLabels?: Record<string, string>
  schema: Schema
  // The schema's first example, which a list or map editor spreads over its rows.
  example?: unknown
  // An example to start from, shown while the field is empty: the schema's first example, or its default.
  placeholder?: string
  // The engine fills {{…}} in here, so its editor suggests references.
  templated?: boolean
  // What the field does, from the schema's .describe(); shown in the field's info popover.
  description?: string
  // A toggle for an optional "off"-or-one-value enum: on stores this value, off leaves the field out.
  onValue?: string
  // A toggle whose left-out value means on, such as undoOnFailure: on leaves the field out, off stores false.
  defaultOn?: boolean
}

// What a widget holds while it is being edited: text for inputs, rows for lists and maps.
export type Raw = string | boolean | string[] | [string, string][]

export type Read = { ok: true; value: unknown } | { ok: false; error: string }

// JSONata the engine evaluates against the Run, so its editor suggests the same values a template reads.
const EXPRESSION = new Set(["expr", "when", "each"])
// The base fields every node shares, shown around the type's own fields in this order.
const FIRST = ["label", "id"]
const LAST = ["join", "x", "y"]

const isWrapper = (s: Schema) => def(s).type === "optional" || def(s).type === "default"

// The schema under its optional and default wrappers.
function unwrap(schema: Schema): Schema {
  let inner = schema
  while (isWrapper(inner)) inner = def(inner).innerType!

  return inner
}

// .describe() may sit outside or inside .optional(), so the outermost text wins and the inner ones are fallbacks.
export function descriptionOf(schema: Schema): string | undefined {
  for (let s: Schema | undefined = schema; s; s = isWrapper(s) ? def(s).innerType : undefined) {
    if (s.description) return s.description
  }

  return undefined
}

// The first of the examples .meta() gave, read through the wrappers like the description.
export function exampleOf(schema: Schema): unknown {
  for (let s: Schema | undefined = schema; s; s = isWrapper(s) ? def(s).innerType : undefined) {
    const examples = s.meta?.()?.examples
    if (Array.isArray(examples) && examples.length) return examples[0]
  }

  return undefined
}

// An example as an input's placeholder: text as it is, anything else as the JSON it would be typed as.
export function placeholderOf(example: unknown): string | undefined {
  if (example === undefined) return undefined

  return typeof example === "string" ? example : typeof example === "object" ? JSON.stringify(example, null, 2) : String(example)
}

// The keys of an object schema such as Retry, under its wrappers.
export function shapeOf(schema: Schema): Record<string, Schema> {
  return def(unwrap(schema)).shape ?? {}
}

export function describe(key: string, schema: Schema): Field | undefined {
  let inner = schema
  let optional = false
  while (isWrapper(inner)) {
    optional ||= def(inner).type === "optional"
    inner = def(inner).innerType!
  }

  const d = def(inner)
  const example = exampleOf(schema)
  const base = { key, optional, integer: false, options: [] as string[], schema, description: descriptionOf(schema), example, placeholder: placeholderOf(example) }
  switch (d.type) {
    case "string": return { ...base, kind: EXPRESSION.has(key) ? "expression" : "text" }
    case "number": return { ...base, kind: "number", integer: (inner as { format?: string | null }).format === "safeint" }
    case "boolean": return { ...base, kind: "toggle" }
    // A retry gets a form of its own; other nested settings are edited as JSON and checked against their schema.
    case "object": return { ...base, kind: key === "retry" ? "retry" : "json" }
    // So is a union of shapes, such as a human node's answer options.
    case "union": return { ...base, kind: "json" }
    case "enum": {
      const options = Object.values(d.entries!).map(String)
      // An optional switch such as cache: "off" | "tree" reads as on or off, not as a choice of two words.
      if (optional && options.length === 2 && options[0] === "off") return { ...base, kind: "toggle", onValue: options[1] }

      return { ...base, kind: "enum", options }
    }
    // A human node's channels get tick boxes of their own, fed by the server's channel list; a switch's cases and a trigger's inputs get rows.
    case "array": return def(d.element!).type === "string" ? { ...base, kind: "list" } : key === "channels" || key === "cases" || key === "inputs" ? { ...base, kind: key } : undefined
    case "record": return def(d.valueType!).type === "string" ? { ...base, kind: "map" } : { ...base, kind: "json" }
    // The node type is the discriminator, not a field: changing it makes a different node.
    default: return undefined
  }
}

// A field the engine fills in gets an editor that knows {{…}}, whatever shape its value has.
const asTemplate = <F extends Field>(f: F): F => ({ ...f, templated: true, kind: f.kind === "text" ? "template" : f.kind })

function fieldsOf(shape: Record<string, Schema>): Field[] {
  const keys = Object.keys(shape)
  const ordered = [...FIRST, ...keys.filter(k => !FIRST.includes(k) && !LAST.includes(k)), ...LAST].filter(k => k in shape)

  return ordered.flatMap(k => describe(k, shape[k]!) ?? [])
}

const nodeSchemas = new Map(Node.options.map(o => [o.shape.type.value as NodeType, o]))

export function nodeFields(type: NodeType): Field[] {
  return fieldsOf(nodeSchemas.get(type)!.shape).map(f => (isTemplateField(type, f.key) ? asTemplate(f) : f)).map(f => {
    if (f.key === "retry") return { ...f, options: RETRY_KINDS[type] ?? [] }
    if (type === "decision" && f.key === "mode") return { ...f, optionLabels: { expr: "boolean" } }
    if (type === "agent" && f.key === "model") return { ...f, kind: "model", options: CLAUDE_MODELS }
    if (type === "agent" && f.key === "tools") return { ...f, kind: "tools", options: CLAUDE_TOOLS }

    return f
  })
}

// The current Claude models an agent node is offered, from @fl0/graph so suggestions offer the same; any other id, or a {{…}} template, is typed as a custom model.
export const CLAUDE_MODELS: string[] = [...GRAPH_CLAUDE_MODELS]

// Claude Code's built-in tools, which the engine passes as allowedTools; an MCP tool is added by name.
export const CLAUDE_TOOLS = ["Read", "Edit", "Write", "Bash", "Glob", "Grep", "Skill", "WebFetch", "WebSearch", "Agent", "NotebookEdit", "TodoWrite"]

// The fields a node shows: those its source or mode doesn't rule out, and any the Flow's validation flags, so a hidden value's issue can still be fixed.
export function shownFields(node: FlowNode, fields: Field[], issues: Map<string, string[]>): Field[] {
  return fields.filter(f => issues.has(f.key) || applies(node, f.key))
}

function applies(node: FlowNode, key: string): boolean {
  if (node.type === "trigger") {
    if (key === "cron" || key === "catchupMin") return node.source === "cron"
    if (key === "adapter" || key === "event" || key === "config") return node.source === "adapter"
    // Only fl0 watch's runs can overlap; a manual start is never turned away.
    if (key === "overlap") return node.source !== "manual"
    // An adapter's payload comes from its schema, and a cron tick carries none.
    if (key === "inputs") return node.source === "manual"
  }
  if (node.type === "decision") {
    if (key === "expr") return node.mode === "expr"
    if (key === "rubric") return node.mode === "judge"
    if (key === "cases") return node.mode === "switch"
  }
  // They shape how a subflow goes through its each list, so they show only with one.
  if (node.type === "subflow" && (key === "concurrency" || key === "toleratedFailures")) return node.each !== undefined

  return true
}

// The failure kinds each node type can fail with, which a retry's `on` matches.
export const RETRY_KINDS: Partial<Record<NodeType, string[]>> = {
  agent: ["agent:error_during_execution", "agent:error_max_turns", "agent:error_max_budget_usd"],
  script: ["script"],
  gate: ["script"],
  store: ["adapter"],
}

// A retry switched on starts here, retrying every kind this node type can fail with, so it works as it stands.
export function newRetry(kinds: string[]): Record<string, unknown> {
  return { maxAttempts: 3, intervalSec: 5, backoffRate: 2, maxDelaySec: 300, on: kinds }
}

// `on` survives only for validation to refuse. Each end is edited as its node; its port is the handle it was drawn from, shown read-only.
export function edgeFields(): Field[] {
  const { id, from, to, on: _on, guessed: _guessed, ...rest } = Edge.shape

  return fieldsOf({ id, from: from.shape.node, to: to.shape.node, ...rest })
}

// Where a Flow-level field lives: on the Flow itself, in its policy, or in its workspace.
export type FlowFieldGroup = "flow" | "policy" | "workspace"
export type FlowField = Field & { group: FlowFieldGroup }

const WORKSPACE_TYPES = Workspace.options.map(o => o.shape.type.value)
const worktree = Workspace.options.find(o => o.shape.type.value === "worktree")!

// The workspace type picks a member of the union, so it is an enum of the union's types rather than a schema field.
const workspaceType: Field = {
  key: "workspace",
  kind: "enum",
  optional: false,
  integer: false,
  options: WORKSPACE_TYPES,
  optionLabels: { inherit: "⇡ parent's" },
  schema: { safeParse: v => (WORKSPACE_TYPES.includes(v as never) ? { success: true } : { success: false, error: { issues: [{ message: `must be one of ${WORKSPACE_TYPES.join(", ")}` }] } }) },
}

// The Flow's id, name, Run title, policy and workspace, in the order the inspector shows them; the branch and base only for a worktree.
export function flowFields(workspace: Flow["workspace"]): FlowField[] {
  const of = (group: FlowFieldGroup, shape: Record<string, Schema>, keys: string[]) => keys.map(k => ({ ...describe(k, shape[k]!)!, group }))

  return [
    ...of("flow", FlowFields.shape, ["id", "name"]),
    ...of("flow", FlowFields.shape, ["runTitle"]).map(asTemplate),
    ...of("policy", Policy.shape, ["budgetUsd", "maxAgents", "maxRuns", "guard", "protect"]),
    ...of("policy", Policy.shape, ["undoOnFailure"]).map(f => ({ ...f, defaultOn: true })),
    { ...workspaceType, group: "workspace" },
    ...(workspace.type === "worktree" ? of("workspace", worktree.shape, [...WORKSPACE_TEMPLATE_FIELDS]).map(asTemplate) : []),
  ]
}

// A new worktree needs a branch; the run id is the one template every trigger can fill.
export const DEFAULT_BRANCH = "run/{{run.id}}"

// Saving under another Flow's id would overwrite it, so the id must be one the server doesn't list.
export function checkFlowId(id: string, current: string, saved: boolean, flowIds: string[]): string | undefined {
  if (saved && id === current) return undefined

  return flowIds.includes(id) ? `a saved Flow already has the id "${id}"` : undefined
}

// The Flow-wide issues that land on the Flow's own fields, keyed by field: "policy.guard.1" is the guard field's.
export function flowIssues(issues: Issue[]): Map<string, string[]> {
  const byField = new Map<string, string[]>()
  for (const issue of issues) {
    const field = flowFieldAt(issue.path)
    if (field) byField.set(field, [...byField.get(field) ?? [], issue.message])
  }

  return byField
}

function flowFieldAt(path: string): string | undefined {
  const [head, sub] = path.split(".")
  if (head === "id" || head === "name" || head === "runTitle") return head
  if (head === "policy") return sub
  if (head === "workspace") return WORKSPACE_TEMPLATE_FIELDS.find(f => f === sub) ?? "workspace"
  // An output's issue keeps its whole path, so the Outputs editor shows it on the row it names.
  if (head === "kind" || head === "outputs") return path

  return undefined
}

// The value a widget shows for a stored value.
export function toRaw(field: Field, value: unknown): Raw {
  switch (field.kind) {
    case "number": return value === undefined ? "" : String(value)
    case "toggle": return field.onValue ? value === field.onValue : field.defaultOn && value === undefined ? true : value === true
    case "list": return [...(value as string[] | undefined ?? [])]
    case "map": return Object.entries(value as Record<string, string> | undefined ?? {})
    case "tools": return [...(value as string[] | undefined ?? [])]
    case "channels":
    case "inputs":
    case "cases":
    case "retry":
    case "json": return value === undefined ? "" : JSON.stringify(value, null, 2)
    default: return value === undefined ? "" : String(value)
  }
}

// Turns what was typed into a value and checks it against the field's own schema.
export function readField(field: Field, raw: Raw): Read {
  const parsed = parseRaw(field, raw)
  if (!parsed.ok) return parsed

  const checked = field.schema.safeParse(parsed.value)
  if (checked.success) return parsed
  // Inside a JSON value, say which key is wrong.
  const issue = checked.error.issues[0]!
  const at = (issue.path ?? []).map(String).join(".")

  return { ok: false, error: at ? `${at}: ${issue.message}` : issue.message }
}

function parseRaw(field: Field, raw: Raw): Read {
  switch (field.kind) {
    case "number": {
      const text = (raw as string).trim()
      if (text === "") return { ok: true, value: undefined }
      // Number("") and Number(" ") are 0, so only call a non-blank string a number.
      const n = Number(text)
      return { ok: true, value: Number.isNaN(n) ? text : n }
    }
    case "toggle": return { ok: true, value: field.onValue ? (raw ? field.onValue : undefined) : field.defaultOn ? (raw ? undefined : false) : raw }
    case "map": {
      const rows = raw as [string, string][]
      const keys = rows.map(([k]) => k.trim())
      if (keys.some(k => k === "")) return { ok: false, error: "every entry needs a key" }
      const dupe = keys.find((k, i) => keys.indexOf(k) !== i)
      if (dupe) return { ok: false, error: `duplicate key "${dupe}"` }

      return { ok: true, value: Object.fromEntries(rows.map(([k, v]) => [k.trim(), v])) }
    }
    case "channels":
    case "inputs":
    case "cases":
    case "retry":
    case "json": {
      if ((raw as string).trim() === "") return { ok: true, value: undefined }
      try {
        return { ok: true, value: JSON.parse(raw as string) }
      } catch (err) {
        return { ok: false, error: `not valid JSON: ${(err as Error).message}` }
      }
    }
    case "text":
    case "template":
    case "expression":
    case "enum":
    case "model":
      // An empty optional string means the field is unset, so it drops out of the saved Flow.
      return { ok: true, value: raw === "" && field.optional ? undefined : raw }
    default: return { ok: true, value: raw }
  }
}

export function sameRaw(a: Raw, b: Raw): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

// Ids are referenced elsewhere in the Flow, so a new one must not collide with another node's or edge's.
export function checkId(kind: "node" | "edge", id: string, current: string, flow: Flow): string | undefined {
  if (id === current) return undefined
  const taken = (kind === "node" ? flow.nodes : flow.edges).some(item => item.id === id)

  return taken ? `another ${kind} already has the id "${id}"` : undefined
}

// The Flow-wide checks (JSONata, template refs, loops) that land on one node or edge, keyed by field; "" is the item itself.
export function issuesFor(issues: Issue[], kind: "nodes" | "edges", item: FlowNode | FlowEdge, index: number): Map<string, string[]> {
  const byField = new Map<string, string[]>()
  for (const issue of issues) {
    const [head, at, ...rest] = issue.path.split(".")
    if (head !== kind || (at !== item.id && at !== String(index))) continue
    const field = kind === "edges" ? edgeField(rest) : rest[0] ?? ""
    byField.set(field, [...byField.get(field) ?? [], issue.message])
  }

  return byField
}

// An end's node is the field the form shows for it, as `from`; its port stays apart, as `from.port`.
const edgeField = ([key = "", part]: string[]) => ((key === "from" || key === "to") && part === "port" ? `${key}.port` : key)

const LABELS: Record<string, string> = {
  id: "Id",
  cmd: "Command",
  expr: "Expression",
  op: "Operation",
  args: "Arguments",
  join: "Join incoming edges",
  when: "When (JSONata)",
  budgetUsd: "Budget (USD)",
  maxAgents: "Agents at once",
  maxRuns: "Runs at once",
  timeoutSec: "Timeout (seconds)",
  timeoutMin: "Timeout (minutes)",
  intervalSec: "Interval (seconds)",
  maxDelaySec: "Max delay (seconds)",
  on: "Retry on",
  output: "Output schema (JSON Schema)",
}

export function labelOf(key: string): string {
  if (LABELS[key]) return LABELS[key]
  const words = key.replace(/([A-Z])/g, " $1").toLowerCase()

  return words[0]!.toUpperCase() + words.slice(1)
}

// A text field for one key of a channel's config: a template, checked by the server since the browser has only its JSON Schema.
export function channelConfigField(key: string, optional: boolean, description?: string, placeholder?: string): Field {
  return { key, kind: "template", optional, integer: false, options: [], schema: { safeParse: () => ({ success: true }) }, description, placeholder }
}
