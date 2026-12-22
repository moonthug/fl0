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

// Field names aren't rendered as they key the answer; empty or repeated choices are dropped so no blank or doubled button shows.
export function renderOptions(options: HumanOptions | undefined, context: Record<string, unknown>): HumanOptions | undefined {
  if (!options) return undefined
  const render = (choices?: string[]) => choices && [...new Set(choices.map(c => renderTemplate(c, context)))].filter(Boolean)

  if (options.kind === "pick") return { kind: "pick", choices: typeof options.choices === "string" ? listOf(options.choices, context) : render(options.choices)! }

  return options.kind === "choice"
    ? { kind: "choice", choices: render(options.choices)! }
    : { kind: "form", fields: options.fields.map(f => ({ ...f, label: renderTemplate(f.label, context), ...(f.choices && { choices: render(f.choices) }) })) }
}

// A whole template that names a list of text renders to it, deduplicated; anything else to no choices, which fails the node.
function listOf(template: string, context: Record<string, unknown>): string[] {
  const path = template.slice(2, -2).trim()
  const value = path.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], context)

  return Array.isArray(value) && value.every(v => typeof v === "string") ? [...new Set(value)].filter(Boolean) : []
}
