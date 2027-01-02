import type { HumanAnswer, HumanOptions } from "./schema.ts"

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export type Reply = { ok: true; answer: HumanAnswer } | { ok: false; problem: string }

// Typed replies match choices ignoring case but keep other text, while a bad form reply is refused so a form's answer is always an object.
export function readReply(options: HumanOptions | undefined, text: string): Reply {
  if (!options) return { ok: true, answer: text }
  if (options.kind === "choice") return { ok: true, answer: options.choices.find(c => same(c, text)) ?? text }
  if (options.kind === "pick") return readPick(options.choices as string[], text)

  return readForm(options.fields, text)
}

type FormField = Extract<HumanOptions, { kind: "form" }>["fields"][number]

// A form field's choices as it was asked; a template still to render gives none.
export const choicesOf = (field: Pick<FormField, "choices">): string[] | undefined => (typeof field.choices === "string" ? undefined : field.choices)

// A reply of `ok` keeps every prefilled value; a field the reply leaves out keeps its own, exactly as it was offered.
function readForm(fields: FormField[], text: string): Reply {
  const keep = same(text, "ok")
  const { given, unread, twice } = keep ? { given: {}, unread: [], twice: undefined } : formValues(fields, text)
  if (twice) return { ok: false, problem: `${twice} is given two different answers` }
  const missing = fields.filter(f => given[f.name] === undefined && f.value === undefined).map(f => f.name)
  if (missing.length) return { ok: false, problem: `missing ${missing.join(", ")}` }
  // A line that can't be read may have meant a field left on its value, so `no thanks` never passes for a prefilled yes.
  if (unread.length && fields.some(f => given[f.name] === undefined)) return { ok: false, problem: `"${unread[0]}" isn't a field or one of the choices` }

  if (!keep && !Object.keys(given).length) return { ok: false, problem: "it names no field" }

  const values: Record<string, string> = {}
  for (const field of fields) {
    const value = given[field.name] ?? field.value!
    const picked = choicesOf(field) ? choiceOf(choicesOf(field)!, value) : value
    if (picked === undefined) return { ok: false, problem: `${field.name} must be one of: ${choicesOf(field)!.join(", ")}` }
    values[field.name] = picked
  }

  return { ok: true, answer: values }
}

// An exact match first, so choices that differ only in case each stay reachable.
const choiceOf = (choices: string[], value: string) => choices.find(c => c === value.trim()) ?? choices.find(c => same(c, value))

// The fields with a prefilled value whose answer differs from it, ignoring surrounding space; empty for any answer but a form's.
export function editedFields(options: HumanOptions | undefined, answer: HumanAnswer): string[] {
  if (options?.kind !== "form" || typeof answer !== "object" || Array.isArray(answer)) return []

  return options.fields.filter(f => f.value !== undefined && (answer[f.name] ?? "").trim() !== f.value.trim()).map(f => f.name)
}

// The values a reply gives, by field name, and what in it names no field; `twice` names a field given two different answers.
function formValues(fields: FormField[], text: string): { given: Record<string, string>; unread: string[]; twice?: string } {
  const fieldOf = (key: string) => fields.find(f => same(key, f.name) || (f.label !== "" && same(key, f.label)))
  const given: Record<string, string> = {}
  const unread: string[] = []
  let twice: string | undefined
  const set = (field: FormField, value: string) => {
    const was = given[field.name]
    // A choice repeated in another case is the same answer; free text must match exactly.
    if (was !== undefined && (field.choices ? !same(was, value) : was !== value)) twice ??= field.name
    given[field.name] = value
  }
  try {
    const json: unknown = JSON.parse(text)
    if (typeof json === "object" && json !== null && !Array.isArray(json)) {
      for (const [k, v] of Object.entries(json)) {
        const field = fieldOf(k)
        if (field) set(field, String(v))
        else unread.push(k)
      }

      return { given, unread, twice }
    }
  } catch {}

  for (const line of text.split("\n").map(l => l.trim().replace(/^[-*]\s*/, "")).filter(Boolean)) {
    const m = /^([^:]+):(.*)$/.exec(line)
    const named = m && fieldOf(m[1]!)
    // A choice sent on its own, such as `no`, answers the one field that offers it.
    const offering = fields.filter(f => choicesOf(f)?.some(c => same(c, line)))
    if (named) set(named, m[2]!.trim())
    else if (offering.length === 1) set(offering[0]!, line)
    else unread.push(line)
  }

  return { given, unread, twice }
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
