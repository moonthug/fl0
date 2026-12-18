import type { FlowNode, JsonSchema, OutputCatalog } from "@fl0/graph"

// How one key of an adapter's config or args is edited: a select of its values, true/false, or text.
export type KeyKind = { kind: "enum"; options: string[] } | { kind: "boolean" } | { kind: "text" }

export type AdapterKey = KeyKind & { key: string; optional: boolean; description?: string; placeholder?: string }

const members = (s: JsonSchema): JsonSchema[] => (Array.isArray(s.anyOf) ? s.anyOf : Array.isArray(s.oneOf) ? s.oneOf : [s]) as JsonSchema[]
const types = (s: JsonSchema): unknown[] => (Array.isArray(s.type) ? s.type : [s.type])
const enumOf = (s: JsonSchema): string[] | undefined => (Array.isArray(s.enum) ? s.enum.map(String) : undefined)

// Values are stored as strings, so a flag that takes a boolean or the strings "true"/"false" is a true/false choice too.
export function keyKind(schema: JsonSchema): KeyKind {
  const parts = members(schema)
  if (parts.some(p => types(p).includes("boolean"))) {
    const rest = parts.filter(p => !types(p).includes("boolean"))
    if (rest.every(p => types(p).includes("string") && (enumOf(p) ?? ["true", "false"]).every(v => v === "true" || v === "false"))) return { kind: "boolean" }
  }
  const enums = parts.map(enumOf)
  if (enums.every(e => e !== undefined)) return { kind: "enum", options: [...new Set(enums.flat())] }

  return { kind: "text" }
}

// What an empty key's input shows: the JSON Schema's first example, or else its default, as the text it would be typed as.
export function placeholderOfKey(schema: JsonSchema | undefined): string | undefined {
  const value = Array.isArray(schema?.examples) && schema.examples.length ? schema.examples[0] : schema?.default
  // An empty default, such as no labels, has nothing to show.
  if (value === undefined || value === "" || (Array.isArray(value) && !value.length)) return undefined

  return typeof value === "string" ? value : JSON.stringify(value)
}

// The keys an object schema takes, in its order; a key is optional unless `required` names it.
export function adapterKeys(schema: JsonSchema): AdapterKey[] {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>
  const required = (schema.required ?? []) as string[]

  return Object.entries(properties).map(([key, s]) => ({
    key,
    optional: !required.includes(key),
    description: typeof s.description === "string" ? s.description : undefined,
    placeholder: placeholderOfKey(s),
    ...keyKind(s),
  }))
}

// Sets one key of a config or args record; an unset or empty value takes the key out.
export function writeKey(record: Record<string, string>, key: string, value: string | undefined): Record<string, string> {
  const { [key]: _, ...rest } = record

  return value === undefined || value === "" ? rest : { ...rest, [key]: value }
}

// Stored keys the schema doesn't know, so they stay on show rather than being lost silently.
export function unknownKeys(record: Record<string, string>, keys: AdapterKey[]): string[] {
  return Object.keys(record).filter(k => !keys.some(f => f.key === k))
}

type Part = "triggers" | "ops"

// The adapters that offer triggers, or ops, for a trigger or store node to pick from.
export function adaptersWith(catalog: OutputCatalog, part: Part): string[] {
  return Object.keys(catalog).filter(a => Object.keys(catalog[a]![part]).length > 0)
}

// An adapter's trigger events or ops; none for an adapter the catalog doesn't have.
export function namesOf(catalog: OutputCatalog, adapter: string | undefined, part: Part): string[] {
  return Object.keys((adapter && catalog[adapter]?.[part]) || {})
}

// The JSON Schema of what a trigger's config or a store op's args take, when the catalog has it.
export function inputSchemaOf(catalog: OutputCatalog | undefined, adapter: string | undefined, name: string | undefined, part: Part): JsonSchema | undefined {
  if (!catalog || !adapter || !name) return undefined
  const entry = catalog[adapter]

  return part === "triggers" ? entry?.triggerConfigs?.[name] : entry?.opInputs?.[name]
}

// A value outside the offered choices is typed by hand: an id the list lacks, or a {{…}} template.
export function isCustom(value: string, options: string[]): boolean {
  return value !== "" && !options.includes(value)
}

// The choices a node's key is picked from, when there is a list to pick from: adapters and their events or ops from the catalog, saved Flows for a subflow.
// Undefined leaves the key as text, as it is while the catalog loads or if it can't.
export function choicesFor(node: FlowNode, key: string, catalog: OutputCatalog | undefined, flowIds: string[]): string[] | undefined {
  if (node.type === "subflow" && key === "flow") return flowIds
  // An empty catalog is one that failed to load, so there is nothing to pick from.
  if (!catalog || !Object.keys(catalog).length || (node.type !== "trigger" && node.type !== "store")) return undefined
  const part: Part = node.type === "trigger" ? "triggers" : "ops"
  if (key === "adapter") return adaptersWith(catalog, part)
  if ((node.type === "trigger" && key === "event") || (node.type === "store" && key === "op")) return namesOf(catalog, node.adapter, part)

  return undefined
}

// A new adapter keeps the node's event or op only if it has one of that name too.
export function adapterPatch(node: FlowNode, adapter: string | undefined, catalog: OutputCatalog | undefined): Partial<FlowNode> {
  if (!catalog || (node.type !== "trigger" && node.type !== "store")) return { adapter } as Partial<FlowNode>
  if (node.type === "trigger") return { adapter, ...(node.event && !namesOf(catalog, adapter, "triggers").includes(node.event) && { event: undefined }) }

  // A store's op is required, so a cleared one is empty and validation asks for one.
  return { adapter: adapter ?? "", ...(!namesOf(catalog, adapter, "ops").includes(node.op) && { op: "" }) } as Partial<FlowNode>
}
