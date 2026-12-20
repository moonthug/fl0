import type { Flow } from "./schema.ts"

// A graph as one string, the same however it was saved: keys sorted, undefined dropped, and no `version`, so a save that changes nothing but `version` reads as the same graph; layout is kept, so moving a Node changes it (ADR 0018).
// Changing what this returns changes every stored hash, so it needs the care of a format migration (ADR 0014).
export function canonicalFlow(flow: Flow): string {
  const { version: _, ...graph } = flow

  return JSON.stringify(sorted(graph))
}

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(v => (v === undefined ? null : sorted(v)))
  if (value === null || typeof value !== "object") return value

  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter(k => (value as Record<string, unknown>)[k] !== undefined)
      .map(k => [k, sorted((value as Record<string, unknown>)[k])]),
  )
}
