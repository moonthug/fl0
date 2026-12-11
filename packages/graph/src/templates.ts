import type { HumanOptions } from "./schema.ts"

const TEMPLATE = /\{\{\s*([^}]+?)\s*\}\}/g

export function templateRefs(text: string): string[] {
  return templateSpans(text).map(s => s.ref)
}

// Where each {{…}} sits in the text, for an editor to mark them.
export function templateSpans(text: string): { from: number; to: number; ref: string }[] {
  return [...text.matchAll(TEMPLATE)].map(m => ({ from: m.index, to: m.index + m[0].length, ref: m[1]! }))
}

export function renderTemplate(text: string, context: Record<string, unknown>): string {
  return text.replace(TEMPLATE, (_, path: string) => {
    const value = path.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], context)

    return value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value)
  })
}

// Renders a human node's choices and labels; field names stay as written, as they key the answer.
// A choice that renders empty or repeats an earlier one is dropped, so no blank or doubled button shows; the executor refuses a list left empty.
export function renderOptions(options: HumanOptions | undefined, context: Record<string, unknown>): HumanOptions | undefined {
  if (!options) return undefined
  const render = (choices?: string[]) => choices && [...new Set(choices.map(c => renderTemplate(c, context)))].filter(Boolean)

  return options.kind === "choice"
    ? { kind: "choice", choices: render(options.choices)! }
    : { kind: "form", fields: options.fields.map(f => ({ ...f, label: renderTemplate(f.label, context), ...(f.choices && { choices: render(f.choices) }) })) }
}
