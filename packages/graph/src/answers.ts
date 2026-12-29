import type { HumanAnswer, HumanOptions } from "./schema.ts"

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export type Reply = { ok: true; answer: HumanAnswer } | { ok: false; problem: string }

// Typed replies match choices ignoring case but keep other text, while a bad form reply is refused so a form's answer is always an object.
export function readReply(options: HumanOptions | undefined, text: string): Reply {
  if (!options) return { ok: true, answer: text }
  if (options.kind === "choice") return { ok: true, answer: options.choices.find(c => same(c, text)) ?? text }
  if (options.kind === "pick") return readPick(options.choices as string[], text)

  // A reply of `ok` keeps every prefilled value; a field the reply leaves out keeps its own.
  const given = same(text, "ok") ? {} : formValues(text)
  const keyOf = (field: { name: string; label: string }) => Object.keys(given).find(k => same(k, field.name) || (field.label !== "" && same(k, field.label)))
  const missing = options.fields.filter(f => keyOf(f) === undefined && f.value === undefined).map(f => f.name)
  if (missing.length) return { ok: false, problem: `missing ${missing.join(", ")}` }
  const values: Record<string, string> = {}
  for (const field of options.fields) {
    const key = keyOf(field)
    const value = key === undefined ? field.value! : given[key]!
    const picked = field.choices ? field.choices.find(c => same(c, value)) : value
    if (picked === undefined) return { ok: false, problem: `${field.name} must be one of: ${field.choices!.join(", ")}` }
    values[field.name] = picked
  }

  return { ok: true, answer: values }
}

// The fields with a prefilled value whose answer differs from it, ignoring surrounding space; empty for any answer but a form's.
export function editedFields(options: HumanOptions | undefined, answer: HumanAnswer): string[] {
  if (options?.kind !== "form" || typeof answer !== "object" || Array.isArray(answer)) return []

  return options.fields.filter(f => f.value !== undefined && (answer[f.name] ?? "").trim() !== f.value.trim()).map(f => f.name)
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

// A pick is answered with the choices' numbers or names, separated by commas or lines, or `none`.
function readPick(choices: string[], text: string): Reply {
  const whole = choices.find(c => same(c, text))
  if (whole !== undefined) return { ok: true, answer: [whole] }
  if (same(text, "none") || !text.trim()) return { ok: true, answer: [] }
  const picked: string[] = []
  for (const part of text.split(/[,\n]/).map(p => p.trim()).filter(Boolean)) {
    const choice = /^\d+$/.test(part) ? choices[Number(part) - 1] : choices.find(c => same(c, part))
    if (choice === undefined) return { ok: false, problem: `"${part}" isn't one of 1 to ${choices.length}` }
    if (!picked.includes(choice)) picked.push(choice)
  }

  return { ok: true, answer: picked }
}
