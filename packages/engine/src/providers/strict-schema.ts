// Codex answers in OpenAI's strict mode, which refuses an object that leaves a property optional or allows others: optional becomes required but nullable.

type Schema = Record<string, any>

const isObjectSchema = (s: Schema) => s.type === "object" || (s.properties !== undefined && typeof s.properties === "object")

// The schema as strict mode accepts it; the one given is left as it was.
export function strictSchema(schema: Schema): Schema {
  return strict(schema)
}

function strict(schema: unknown): any {
  if (Array.isArray(schema)) return schema.map(strict)
  if (!schema || typeof schema !== "object") return schema

  const s: Schema = { ...(schema as Schema) }
  for (const key of ["items", "anyOf", "oneOf", "allOf", "not"]) if (s[key] !== undefined) s[key] = strict(s[key])
  for (const key of ["$defs", "definitions"]) if (s[key]) s[key] = mapValues(s[key], strict)

  if (isObjectSchema(s) && s.properties) {
    const required = new Set<string>(s.required ?? [])
    s.properties = mapValues(s.properties, (prop, name) => (required.has(name) ? strict(prop) : nullable(strict(prop))))
    s.required = Object.keys(s.properties)
    s.additionalProperties = false
  }

  return s
}

function nullable(s: Schema): Schema {
  if (typeof s.type === "string") return s.type === "null" ? s : { ...s, type: [s.type, "null"] }
  if (Array.isArray(s.type)) return s.type.includes("null") ? s : { ...s, type: [...s.type, "null"] }
  if (Array.isArray(s.anyOf)) return s.anyOf.some((a: Schema) => a?.type === "null") ? s : { ...s, anyOf: [...s.anyOf, { type: "null" }] }

  return { anyOf: [s, { type: "null" }] }
}

// An answer to strictSchema(schema) in the shape schema asked for: a null in a property schema left optional is dropped.
export function withoutNulls(value: unknown, schema: Schema): unknown {
  if (!schema || typeof schema !== "object") return value
  if (Array.isArray(value)) return schema.items ? value.map(v => withoutNulls(v, schema.items)) : value
  if (!value || typeof value !== "object" || !schema.properties) return value

  const required = new Set<string>(schema.required ?? [])
  const out: Record<string, unknown> = {}
  for (const [key, v] of Object.entries(value)) {
    const prop = schema.properties[key]
    if (v === null && !required.has(key)) continue
    out[key] = prop ? withoutNulls(v, prop) : v
  }

  return out
}

function mapValues(obj: Record<string, unknown>, fn: (v: any, k: string) => unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(v, k)]))
}
