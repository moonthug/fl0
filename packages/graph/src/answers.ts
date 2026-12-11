import type { HumanAnswer, HumanOptions } from "./schema.ts"

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export type Reply = { ok: true; answer: HumanAnswer } | { ok: false; problem: string }

// A reply typed on a channel such as Matrix, read against how the node may be answered.
// A choice is matched ignoring case, and any other reply is kept as typed; a form is read from "name: value" lines or a JSON object.
// A form reply missing a field, or with a value outside a field's choices, is refused with why, so a form's answer is always an object.
export function readReply(options: HumanOptions | undefined, text: string): Reply {
  if (!options) return { ok: true, answer: text }
  if (options.kind === "choice") return { ok: true, answer: options.choices.find(c => same(c, text)) ?? text }

  const given = formValues(text)
  const keyOf = (field: { name: string; label: string }) => Object.keys(given).find(k => same(k, field.name) || (field.label !== "" && same(k, field.label)))
  const missing = options.fields.filter(f => keyOf(f) === undefined).map(f => f.name)
  if (missing.length) return { ok: false, problem: `missing ${missing.join(", ")}` }
  const values: Record<string, string> = {}
  for (const field of options.fields) {
    const value = given[keyOf(field)!]!
    const picked = field.choices ? field.choices.find(c => same(c, value)) : value
    if (picked === undefined) return { ok: false, problem: `${field.name} must be one of: ${field.choices!.join(", ")}` }
    values[field.name] = picked
  }

  return { ok: true, answer: values }
}

function formValues(text: string): Record<string, string> {
  try {
    const json: unknown = JSON.parse(text)
    if (typeof json === "object" && json !== null && !Array.isArray(json)) return Object.fromEntries(Object.entries(json).map(([k, v]) => [k, String(v)]))
  } catch {}

  return Object.fromEntries(text.split("\n").flatMap(line => {
    const m = /^\s*(?:[-*]\s*)?([^:]+):(.*)$/.exec(line)
    return m ? [[m[1]!.trim(), m[2]!.trim()]] : []
  }))
}
