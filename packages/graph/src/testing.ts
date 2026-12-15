// For tests about something other than dead ends: gives every node with no edge out an End of its own, as validation requires.
export function ended<T>(flow: T): T {
  const { nodes, edges } = flow as { nodes: { id: string; type: string; x?: number; y?: number }[]; edges: { from: string }[] }
  const dead = nodes.filter(n => n.type !== "end" && !edges.some(e => e.from === n.id))

  return {
    ...flow,
    nodes: [...nodes, ...dead.map(n => ({ id: `${n.id}-end`, type: "end", label: "End", x: (n.x ?? 0) + 300, y: n.y ?? 0 }))],
    edges: [...edges, ...dead.map(n => ({ id: `${n.id}-end`, from: n.id, to: `${n.id}-end` }))],
  }
}
