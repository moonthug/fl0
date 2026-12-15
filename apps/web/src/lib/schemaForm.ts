import { Edge, Node, FlowFields, Policy, Workspace, type Flow, type FlowEdge, type FlowNode, type Issue, type NodeType } from "@fl0/graph"

// The parts of a Zod schema this module reads, so the web app needn't depend on zod itself.
type Schema = {
  safeParse(value: unknown): { success: true } | { success: false; error: { issues: { message: string; path?: PropertyKey[] }[] } }
}
type Def = { type: string; innerType?: Schema; element?: Schema; valueType?: Schema; entries?: Record<string, string> }
const def = (s: Schema) => (s as unknown as { def: Def }).def

export type FieldKind = "text" | "textarea" | "template" | "number" | "enum" | "toggle" | "list" | "map" | "json" | "channels"

export type Field = {
  key: string
  kind: FieldKind
  optional: boolean
  integer: boolean
  options: string[]
  schema: Schema
  // An example to start from, shown while the field is empty.
  placeholder?: string
  // One line under the field on what it takes.
  help?: string
}

// What a widget holds while it is being edited: text for inputs, rows for lists and maps.
export type Raw = string | boolean | string[] | [string, string][]

export type Read = { ok: true; value: unknown } | { ok: false; error: string }

// Prose and expressions get a multi-line box; the rest of the strings fit on one line.
const LONG_TEXT = new Set(["rubric", "expr", "when"])
// Prose the engine renders with {{…}} before an agent or a person reads it.
const TEMPLATE_TEXT = new Set(["prompt", "question", "reason"])
// The base fields every node shares, shown around the type's own fields in this order.
const FIRST = ["label", "id"]
const LAST = ["join", "x", "y"]

export function describe(key: string, schema: Schema): Field | undefined {
  let inner = schema
  let optional = false
  while (def(inner).type === "optional" || def(inner).type === "default") {
    optional ||= def(inner).type === "optional"
    inner = def(inner).innerType!
  }

  const d = def(inner)
  const base = { key, optional, integer: false, options: [] as string[], schema }
  switch (d.type) {
    case "string": return { ...base, kind: TEMPLATE_TEXT.has(key) ? "template" : LONG_TEXT.has(key) ? "textarea" : "text" }
    case "number": return { ...base, kind: "number", integer: (inner as { format?: string | null }).format === "safeint" }
    case "boolean": return { ...base, kind: "toggle" }
    // Nested settings such as `retry` are edited as JSON and checked against their schema.
    case "object": return { ...base, kind: "json" }
    // So is a union of shapes, such as a human node's answer options.
    case "union": return { ...base, kind: "json" }
    case "enum": return { ...base, kind: "enum", options: Object.values(d.entries!).map(String) }
    // A human node's channels get tick boxes of their own, fed by the server's channel list.
    case "array": return def(d.element!).type === "string" ? { ...base, kind: "list" } : key === "channels" ? { ...base, kind: "channels" } : undefined
    case "record": return def(d.valueType!).type === "string" ? { ...base, kind: "map" } : { ...base, kind: "json" }
    // The node type is the discriminator, not a field: changing it makes a different node.
    default: return undefined
  }
}

function fieldsOf(shape: Record<string, Schema>): Field[] {
  const keys = Object.keys(shape)
  const ordered = [...FIRST, ...keys.filter(k => !FIRST.includes(k) && !LAST.includes(k)), ...LAST].filter(k => k in shape)

  return ordered.flatMap(k => describe(k, shape[k]!) ?? [])
}

const nodeSchemas = new Map(Node.options.map(o => [o.shape.type.value as NodeType, o]))

export function nodeFields(type: NodeType): Field[] {
  return fieldsOf(nodeSchemas.get(type)!.shape).map(f => (f.key === "retry" ? { ...f, ...retryHints(type) } : f.key === "options" && type === "human" ? { ...f, ...OPTIONS_HINTS } : f))
}

// options is a JSON union, so show both shapes rather than an empty box.
const OPTIONS_HINTS: Pick<Field, "placeholder" | "help"> = {
  placeholder: JSON.stringify({ kind: "choice", choices: ["yes", "no"] }, null, 2),
  help: 'How it may be answered: {"kind":"choice","choices":[…]} for buttons, or {"kind":"form","fields":[{"name","label","choices"?}]} for a form, whose answer is an object by field name. Left out, free text. Choices and labels may hold {{…}}.',
}

// The failure kinds each node type can fail with, which a retry's `on` matches.
const RETRY_KINDS: Partial<Record<NodeType, string[]>> = {
  agent: ["agent:error_during_execution", "agent:error_max_turns", "agent:error_max_budget_usd"],
  script: ["script"],
  gate: ["script"],
  store: ["adapter"],
}

// retry is a JSON object, so show its keys and defaults rather than an empty box.
function retryHints(type: NodeType): Pick<Field, "placeholder" | "help"> {
  const kinds = RETRY_KINDS[type] ?? []
  // The example retries a kind this node type can fail with, so it works as pasted.
  const example = { maxAttempts: 3, intervalSec: 5, backoffRate: 2, maxDelaySec: 300, on: kinds.slice(0, 1) }

  return {
    placeholder: JSON.stringify(example, null, 2),
    help: `Runs the node again on a failure whose kind is in "on", before the run's error edge takes over. maxAttempts counts the first attempt; each wait is multiplied by backoffRate, up to maxDelaySec. Kinds here: ${kinds.join(", ")}. Leaving out "on" retries agent:error_during_execution and adapter only.`,
  }
}

// `on` survives only for validation to refuse; the port is the handle it was drawn from, shown read-only.
export function edgeFields(): Field[] {
  return fieldsOf(Edge.shape).filter(f => f.key !== "on" && f.key !== "guessed" && f.key !== "port")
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
  schema: { safeParse: v => (WORKSPACE_TYPES.includes(v as never) ? { success: true } : { success: false, error: { issues: [{ message: `must be one of ${WORKSPACE_TYPES.join(", ")}` }] } }) },
}

// The Flow's id, name, policy and workspace, in the order the inspector shows them; the branch only for a worktree.
export function flowFields(workspace: Flow["workspace"]): FlowField[] {
  const of = (group: FlowFieldGroup, shape: Record<string, Schema>, keys: string[]) => keys.map(k => ({ ...describe(k, shape[k]!)!, group }))

  return [
    ...of("flow", FlowFields.shape, ["id", "name"]),
    ...of("policy", Policy.shape, ["budgetUsd", "guard", "protect"]),
    { ...workspaceType, group: "workspace" },
    ...(workspace.type === "worktree" ? of("workspace", worktree.shape, ["branch"]) : []),
  ]
}

// A new worktree needs a branch; the run id is the one template every trigger can fill.
export const DEFAULT_BRANCH = "fl0/{{run.id}}"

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
  if (head === "id" || head === "name") return head
  if (head === "policy") return sub
  if (head === "workspace") return sub === "branch" ? "branch" : "workspace"

  return undefined
}

// The value a widget shows for a stored value.
export function toRaw(field: Field, value: unknown): Raw {
  switch (field.kind) {
    case "number": return value === undefined ? "" : String(value)
    case "toggle": return value === true
    case "list": return [...(value as string[] | undefined ?? [])]
    case "map": return Object.entries(value as Record<string, string> | undefined ?? {})
    case "channels":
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
    case "map": {
      const rows = raw as [string, string][]
      const keys = rows.map(([k]) => k.trim())
      if (keys.some(k => k === "")) return { ok: false, error: "every entry needs a key" }
      const dupe = keys.find((k, i) => keys.indexOf(k) !== i)
      if (dupe) return { ok: false, error: `duplicate key "${dupe}"` }

      return { ok: true, value: Object.fromEntries(rows.map(([k, v]) => [k.trim(), v])) }
    }
    case "channels":
    case "json": {
      if ((raw as string).trim() === "") return { ok: true, value: undefined }
      try {
        return { ok: true, value: JSON.parse(raw as string) }
      } catch (err) {
        return { ok: false, error: `not valid JSON: ${(err as Error).message}` }
      }
    }
    case "text":
    case "textarea":
    case "template":
    case "enum":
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
    const field = rest[0] ?? ""
    byField.set(field, [...byField.get(field) ?? [], issue.message])
  }

  return byField
}

const LABELS: Record<string, string> = {
  id: "Id",
  cmd: "Command",
  expr: "Expression",
  op: "Operation",
  args: "Arguments",
  join: "Join incoming edges",
  when: "When (JSONata)",
  budgetUsd: "Budget (USD)",
  timeoutSec: "Timeout (seconds)",
  timeoutMin: "Timeout (minutes)",
  output: "Output schema (JSON Schema)",
}

export function labelOf(key: string): string {
  if (LABELS[key]) return LABELS[key]
  const words = key.replace(/([A-Z])/g, " $1").toLowerCase()

  return words[0]!.toUpperCase() + words.slice(1)
}

// A text field for one key of a channel's config: a template, checked by the server since the browser has only its JSON Schema.
export function channelConfigField(key: string, optional: boolean): Field {
  return { key, kind: "template", optional, integer: false, options: [], schema: { safeParse: () => ({ success: true }) } }
}
