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
