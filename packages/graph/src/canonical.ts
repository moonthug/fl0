import type { Flow } from "./schema.ts"

// A graph as one string, the same however it was saved: keys sorted, undefined dropped, and no `version`, layout or notes, so a save that changes only those reads as the same graph (ADR 0018, ADR 0036).
// Changing what this returns changes every stored hash, so it needs the care of a format migration (ADR 0014).
export function canonicalFlow(flow: Flow): string {
  const { version: _, notes: _notes, nodes, edges, ...rest } = flow
  // Layout is where things sit on the canvas, which the engine ignores.
  const graph = {
    ...rest,
    nodes: nodes.map(({ x: _x, y: _y, ...node }) => node),
    edges: edges.map(({ points: _points, ...edge }) => edge),
  }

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
