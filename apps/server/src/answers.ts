import { choicesOf, type HumanAnswer, type HumanOptions } from "@fl0/graph"

// An answer from a request body: a string, a list of strings, or an object whose values are all strings.
export function readAnswer(value: unknown): HumanAnswer | undefined {
  if (typeof value === "string") return value
  if (Array.isArray(value)) return value.every(v => typeof v === "string") ? value as string[] : undefined
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const entries = Object.entries(value)

  return entries.every(([, v]) => typeof v === "string") ? Object.fromEntries(entries) as Record<string, string> : undefined
}

// Why an answer doesn't fit how the node may be answered, or undefined when it does.
export function answerProblem(options: HumanOptions | undefined, answer: HumanAnswer): string | undefined {
  if (!options) return typeof answer === "string" ? undefined : "the answer must be text"
  if (options.kind === "choice") return typeof answer === "string" && options.choices.includes(answer) ? undefined : `the answer must be one of: ${options.choices.join(", ")}`
  if (options.kind === "pick") {
    const choices = options.choices as string[]
    return Array.isArray(answer) && answer.every(a => choices.includes(a)) ? undefined : `the answer must be a list of any of: ${choices.join(", ")}`
  }
  const names = options.fields.map(f => f.name)
  if (typeof answer === "string" || Array.isArray(answer) || Object.keys(answer).length !== names.length || !names.every(n => n in answer)) return `the answer must be an object with ${names.join(", ")}`
  const off = options.fields.find(f => choicesOf(f) && !choicesOf(f)!.includes(answer[f.name]!))

  return off && `${off.name} must be one of: ${choicesOf(off)!.join(", ")}`
}
