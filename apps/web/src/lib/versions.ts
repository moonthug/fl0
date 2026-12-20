import { edgeKey, type FieldChange, type Flow, type FlowDiff, type FlowEdge } from "@fl0/graph"
import type { VersionSummary } from "./api.ts"

export type VersionRow = VersionSummary & {
  // More than one graph was seen under this version, so the hash tells them apart.
  twoGraphs: boolean
  // The earliest older version with the same graph.
  equals?: number
  label: string
}

export type VersionRef = { version: number; hash: string | null }

export type DiffState = "added" | "changed" | "removed"

export type DiffStates = { nodes: Record<string, DiffState>; edges: Record<string, DiffState> }

// Rows arrive newest first, as the server lists them.
export function versionRows(summaries: VersionSummary[]): VersionRow[] {
  const perVersion = new Map<number, number>()
  for (const s of summaries) perVersion.set(s.version, (perVersion.get(s.version) ?? 0) + 1)

  return summaries.map(s => {
    const twoGraphs = (perVersion.get(s.version) ?? 0) > 1
    const older = s.hash ? summaries.filter(o => o.version < s.version && o.hash === s.hash) : []
    const equals = older.length ? Math.min(...older.map(o => o.version)) : undefined

    return { ...s, twoGraphs, ...(equals !== undefined && { equals }), label: twoGraphs && s.hash ? `v${s.version}·${s.hash.slice(0, 6)}` : `v${s.version}` }
  })
}

// The newest `keep` versions, with every graph of each, and the rest folded away.
export function collapse(rows: VersionRow[], keep: number): { shown: VersionRow[]; earlier: VersionRow[] } {
  const versions = [...new Set(rows.map(r => r.version))].slice(0, keep)
  const shown = rows.filter(r => versions.includes(r.version))

  return { shown, earlier: rows.filter(r => !versions.includes(r.version)) }
}

const ref = (r: VersionRow): VersionRef => ({ version: r.version, hash: r.hash })

// The newest version against the one it was saved from, or the version below it when it names none.
export function defaultPair(rows: VersionRow[]): { before: VersionRef; after: VersionRef } | undefined {
  const newest = rows[0]
  if (!newest) return undefined
  const named = newest.parentVersion === null ? undefined
    : rows.find(r => r.version === newest.parentVersion && (!newest.parentHash || r.hash === newest.parentHash)) ?? rows.find(r => r.version === newest.parentVersion)
  const parent = named ?? rows.find(r => r.version < newest.version)

  return parent && { before: ref(parent), after: ref(newest) }
}

// Edge ids by the key diffFlows matched them on, with the same `#2` for a repeat.
function edgeIds(flow: Flow): Map<string, string> {
  const ids = new Map<string, string>()
  for (const edge of flow.edges) {
    const key = edgeKey(edge, flow)
    let unique = key
    for (let n = 2; ids.has(unique); n++) unique = `${key}#${n}`
    ids.set(unique, edge.id)
  }

  return ids
}

// Node and Edge ids by state; a move alone counts only when layout changes are shown.
export function diffStates(diff: FlowDiff, showLayout: boolean, after?: Flow): DiffStates {
  const nodes: Record<string, DiffState> = {}
  const edges: Record<string, DiffState> = {}
  const ids = after ? edgeIds(after) : new Map<string, string>()

  if (showLayout) {
    for (const moved of diff.layout.moved) {
      if (!moved.startsWith("edge:")) nodes[moved] = "changed"
      else if (ids.has(moved.slice(5))) edges[ids.get(moved.slice(5))!] = "changed"
    }
  }
  for (const { id } of diff.nodes.changed) nodes[id] = "changed"
  for (const { key } of diff.edges.changed) if (ids.has(key)) edges[ids.get(key)!] = "changed"
  for (const n of diff.nodes.added) nodes[n.id] = "added"
  for (const n of diff.nodes.removed) nodes[n.id] = "removed"
  for (const e of diff.edges.added) edges[e.id] = "added"
  for (const e of diff.edges.removed) edges[removedId(e, after)] = "removed"

  return { nodes, edges }
}

// Each canvas of a side-by-side pair, keyed by its own Flow's ids: the older shows what went and what changed, the newer what came and what changed.
// A removed Edge keeps its plain id on the older canvas, even when the newer Flow reuses it for the Edge that replaced it.
export function sideStates(diff: FlowDiff, showLayout: boolean, before: Flow, after: Flow): { left: DiffStates; right: DiffStates } {
  const newer = diffStates(diff, showLayout, after)
  const right: DiffStates = {
    nodes: Object.fromEntries(Object.entries(newer.nodes).filter(([, s]) => s !== "removed")),
    edges: Object.fromEntries(Object.entries(newer.edges).filter(([, s]) => s !== "removed")),
  }
  const ids = edgeIds(before)
  const left: DiffStates = { nodes: {}, edges: {} }
  if (showLayout) {
    for (const moved of diff.layout.moved) {
      if (!moved.startsWith("edge:")) left.nodes[moved] = "changed"
      else if (ids.has(moved.slice(5))) left.edges[ids.get(moved.slice(5))!] = "changed"
    }
  }
  for (const { id } of diff.nodes.changed) left.nodes[id] = "changed"
  for (const { key } of diff.edges.changed) if (ids.has(key)) left.edges[ids.get(key)!] = "changed"
  for (const n of diff.nodes.removed) left.nodes[n.id] = "removed"
  for (const e of diff.edges.removed) left.edges[e.id] = "removed"

  return { left, right }
}

// A removed Edge whose id the newer Flow reuses is drawn under another.
const removedId = (edge: FlowEdge, after?: Flow) => (after?.edges.some(e => e.id === edge.id) ? `removed:${edge.id}` : edge.id)

export type DiffSummary = {
  nodes: { added: number; removed: number; changed: number }
  edges: { added: number; removed: number }
  prompts: { changed: number; added: number; removed: number }
  policy: { path: string; before: unknown; after: unknown }[]
}

export function summary(diff: FlowDiff): DiffSummary {
  const prompts = diff.nodes.changed.flatMap(c => c.fields).filter((f): f is Extract<FieldChange, { kind: "text" }> => f.kind === "text" && f.path === "prompt")
  const lines = prompts.flatMap(p => p.hunks.flatMap(h => h.lines))

  return {
    nodes: { added: diff.nodes.added.length, removed: diff.nodes.removed.length, changed: diff.nodes.changed.length },
    edges: { added: diff.edges.added.length, removed: diff.edges.removed.length },
    prompts: { changed: prompts.length, added: lines.filter(l => l.op === "add").length, removed: lines.filter(l => l.op === "del").length },
    policy: diff.policy.flatMap(f => (f.kind === "value" ? [{ path: f.path, before: f.before, after: f.after }] : [])),
  }
}

// The newer Flow, with what the older one had and it lacks put back where it was.
export function compareView(before: Flow, after: Flow): Flow {
  const nodeIds = new Set(after.nodes.map(n => n.id))
  const keys = new Set(after.edges.map(e => edgeKey(e, after)))
  const removedNodes = before.nodes.filter(n => !nodeIds.has(n.id))
  const removedEdges = before.edges.filter(e => !keys.has(edgeKey(e, before))).map(e => ({ ...e, id: removedId(e, after) }))

  return { ...after, nodes: [...after.nodes, ...removedNodes], edges: [...after.edges, ...removedEdges] }
}
