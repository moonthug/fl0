import { keyedEdges, type FieldChange, type Flow, type FlowDiff, type FlowEdge } from "@fl0/graph"
import type { VersionSummary } from "./api.ts"

export type VersionRow = VersionSummary & {
  // More than one graph was seen under this version, so the hash tells them apart.
  twoGraphs: boolean
  // The earliest older version with the same graph.
  equals?: number
  // A graph that didn't parse has no hash, so it can be asked for only when it is its version's one graph.
  comparable: boolean
  label: string
}

export type VersionRef = { version: number; hash: string | null }

export type DiffState = "added" | "changed" | "removed"

export type DiffStates = { nodes: Record<string, DiffState>; edges: Record<string, DiffState> }

// Rows arrive newest first, as the server lists them.
export function versionRows(all: VersionSummary[]): VersionRow[] {
  // Old histories can hold the same version and hash twice; it is one graph.
  const summaries = all.filter((s, i) => all.findIndex(o => o.version === s.version && o.hash === s.hash) === i)
  const perVersion = new Map<number, number>()
  for (const s of summaries) perVersion.set(s.version, (perVersion.get(s.version) ?? 0) + 1)

  return summaries.map(s => {
    const twoGraphs = (perVersion.get(s.version) ?? 0) > 1
    const older = s.hash ? summaries.filter(o => o.version < s.version && o.hash === s.hash) : []
    const equals = older.length ? Math.min(...older.map(o => o.version)) : undefined

    const comparable = s.hash !== null || (perVersion.get(s.version) ?? 0) === 1

    return { ...s, twoGraphs, comparable, ...(equals !== undefined && { equals }), label: twoGraphs && s.hash ? `v${s.version}·${s.hash.slice(0, 6)}` : `v${s.version}` }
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
export function defaultPair(all: VersionRow[]): { before: VersionRef; after: VersionRef } | undefined {
  const rows = all.filter(r => r.comparable)
  // The server lists newest version first but each version's graphs oldest first, so the newest is the last of the top version.
  const newest = rows.filter(r => r.version === rows[0]?.version).at(-1)
  if (!newest) return undefined
  // A copy's parent is a version of another Flow, which isn't in these rows.
  const named = newest.parentVersion === null || newest.parentId ? undefined
    : rows.find(r => r.version === newest.parentVersion && (!newest.parentHash || r.hash === newest.parentHash)) ?? rows.find(r => r.version === newest.parentVersion)
  // With no older version, the other graph saved under the newest one.
  const parent = named ?? rows.find(r => r.version < newest.version) ?? rows.find(r => r.version === newest.version && r.hash !== newest.hash)

  return parent && { before: ref(parent), after: ref(newest) }
}

// The older version as `before`, so added and removed keep their meaning; two graphs of one version stay as picked.
export function ordered(pair: { before: VersionRef; after: VersionRef }): { before: VersionRef; after: VersionRef } {
  return pair.before.version > pair.after.version ? { before: pair.after, after: pair.before } : pair
}

// Prototype-free, so an id such as `constructor` reads as no state.
const dict = <T>(entries: Iterable<[string, T]> = []): Record<string, T> => Object.assign(Object.create(null) as Record<string, T>, Object.fromEntries(entries))

// The Nodes a diff moved: layout.moved also holds `edge:<key>` and `note:<id>`, which aren't Nodes.
export const movedNodes = (diff: FlowDiff): string[] => diff.layout.moved.filter(m => !m.startsWith("edge:") && !m.startsWith("note:"))

// The Edge keys a diff bent.
const movedEdges = (diff: FlowDiff): string[] => diff.layout.moved.filter(m => m.startsWith("edge:")).map(m => m.slice(5))

// Node and Edge ids by state; a move alone counts only when layout changes are shown.
export function diffStates(diff: FlowDiff, showLayout: boolean, after?: Flow): DiffStates {
  const nodes = dict<DiffState>()
  const edges = dict<DiffState>()
  const ids = new Map(after ? [...keyedEdges(after)].map(([k, e]) => [k, e.id]) : [])

  if (showLayout) {
    for (const id of movedNodes(diff)) nodes[id] = "changed"
    for (const key of movedEdges(diff)) if (ids.has(key)) edges[ids.get(key)!] = "changed"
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
    nodes: dict(Object.entries(newer.nodes).filter(([, s]) => s !== "removed")),
    edges: dict(Object.entries(newer.edges).filter(([, s]) => s !== "removed")),
  }
  const ids = new Map([...keyedEdges(before)].map(([k, e]) => [k, e.id]))
  const left: DiffStates = { nodes: dict(), edges: dict() }
  if (showLayout) {
    for (const id of movedNodes(diff)) left.nodes[id] = "changed"
    for (const key of movedEdges(diff)) if (ids.has(key)) left.edges[ids.get(key)!] = "changed"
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
  // Notes aren't part of the graph (ADR 0036), but a change to them is still a change to show.
  notes: { added: number; removed: number; changed: number; moved: number }
  // A long text, such as a guard, comes as hunks, so it gives the lines it gained and lost.
  policy: ({ path: string; before: unknown; after: unknown } | { path: string; added: number; removed: number })[]
}

export function summary(diff: FlowDiff): DiffSummary {
  const prompts = diff.nodes.changed.flatMap(c => c.fields).filter(f => f.path === "prompt")
  const lines = prompts.flatMap(p => (p.kind === "text" ? p.hunks.flatMap(h => h.lines) : []))

  return {
    nodes: { added: diff.nodes.added.length, removed: diff.nodes.removed.length, changed: diff.nodes.changed.length },
    edges: { added: diff.edges.added.length, removed: diff.edges.removed.length },
    prompts: { changed: prompts.length, added: lines.filter(l => l.op === "add").length, removed: lines.filter(l => l.op === "del").length },
    notes: { added: diff.notes.added.length, removed: diff.notes.removed.length, changed: diff.notes.changed.length, moved: diff.layout.moved.filter(m => m.startsWith("note:")).length },
    policy: diff.policy.map(f => {
      if (f.kind === "value") return { path: f.path, before: f.before, after: f.after }
      const changed = f.hunks.flatMap(h => h.lines)
      return { path: f.path, added: changed.filter(l => l.op === "add").length, removed: changed.filter(l => l.op === "del").length }
    }),
  }
}

// The newer Flow with what diffFlows found removed put back where it was, so the canvas and the summary always agree.
export function compareView(diff: FlowDiff, after: Flow): Flow {
  const removedEdges = diff.edges.removed.map(e => ({ ...e, id: removedId(e, after) }))

  return { ...after, nodes: [...after.nodes, ...diff.nodes.removed], edges: [...after.edges, ...removedEdges] }
}
