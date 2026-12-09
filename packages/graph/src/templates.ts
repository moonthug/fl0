const TEMPLATE = /\{\{\s*([^}]+?)\s*\}\}/g

export function templateRefs(text: string): string[] {
  return [...text.matchAll(TEMPLATE)].map(m => m[1]!)
}

export function renderTemplate(text: string, context: Record<string, unknown>): string {
  return text.replace(TEMPLATE, (_, path: string) => {
    const value = path.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], context)

    return value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value)
  })
}
