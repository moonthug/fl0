import { type Flow, type FlowEdge, type FlowNode, type FlowNote } from "./schema.ts"

// A character range of a line, end exclusive, for the canvas to highlight.
export type TextRange = { start: number; end: number }
export type TextLine = { op: "same" | "add" | "del"; text: string; changed?: TextRange[] }
// Starts are 1-based line numbers, as in a unified diff; a side with no lines starts at the line before.
export type TextHunk = { beforeStart: number; beforeLines: number; afterStart: number; afterLines: number; lines: TextLine[] }

export type FieldChange =
  | { path: string; kind: "value"; before: unknown; after: unknown }
  | { path: string; kind: "text"; hunks: TextHunk[] }

export type FlowDiff = {
  nodes: { added: FlowNode[]; removed: FlowNode[]; changed: { id: string; fields: FieldChange[] }[] }
  edges: { added: FlowEdge[]; removed: FlowEdge[]; changed: { key: string; fields: FieldChange[] }[] }
  policy: FieldChange[]
  workspace: FieldChange[]
  notes: { added: FlowNote[]; removed: FlowNote[]; changed: { id: string; fields: FieldChange[] }[] }
  // Node ids, `edge:<key>` for an Edge whose bend points changed, and `note:<id>` for a note moved or resized.
  layout: { moved: string[] }
  // The same graph: notes aren't part of it (ADR 0036), so notesSame says whether they changed.
  same: boolean
  notesSame: boolean
}

const CONTEXT = 3
const LONG = 80

// What matches an Edge across two versions: its source, the Port it leaves on, and its target.
export function edgeKey({ from, to }: Pick<FlowEdge, "from" | "to">): string {
  return `${from.node}:${from.port}→${to.node}`
}

export function diffFlows(a: Flow, b: Flow): FlowDiff {
  const moved: string[] = []
  const nodes = diffNodes(a.nodes, b.nodes, moved)
  const edges = diffEdges(a, b, moved)
  const policy = diffValue(a.policy, b.policy, "")
  const workspace = diffValue(a.workspace, b.workspace, "")
  const notes = diffNotes(a.notes ?? [], b.notes ?? [], moved)
  const same = !nodes.added.length && !nodes.removed.length && !nodes.changed.length
    && !edges.added.length && !edges.removed.length && !edges.changed.length && !policy.length && !workspace.length

  const notesSame = !notes.added.length && !notes.removed.length && !notes.changed.length

  return { nodes, edges, policy, workspace, notes, layout: { moved }, same, notesSame }
}

function diffNotes(a: FlowNote[], b: FlowNote[], moved: string[]): FlowDiff["notes"] {
  const before = new Map(a.map(n => [n.id, n]))
  const after = new Set(b.map(n => n.id))
  const result: FlowDiff["notes"] = { added: [], removed: a.filter(n => !after.has(n.id)), changed: [] }

  for (const note of b) {
    const old = before.get(note.id)
    if (!old) { result.added.push(note); continue }
    if (old.x !== note.x || old.y !== note.y || old.width !== note.width || old.height !== note.height) moved.push(`note:${note.id}`)
    const fields = [
      ...(old.text === note.text ? [] : [{ path: "text", kind: "text" as const, hunks: diffText(old.text, note.text) }]),
      ...diffValue(old.color, note.color, "color"),
    ]
    if (fields.length) result.changed.push({ id: note.id, fields })
  }

  return result
}

function diffNodes(a: FlowNode[], b: FlowNode[], moved: string[]): FlowDiff["nodes"] {
  const before = new Map(a.map(n => [n.id, n]))
  const after = new Set(b.map(n => n.id))
  const result: FlowDiff["nodes"] = { added: [], removed: a.filter(n => !after.has(n.id)), changed: [] }

  for (const node of b) {
    const old = before.get(node.id)
    if (!old) { result.added.push(node); continue }
    if (old.x !== node.x || old.y !== node.y) moved.push(node.id)
    const { x: _ax, y: _ay, type: oldType, ...oldRest } = old
    const { x: _bx, y: _by, type, ...rest } = node
    const fields = [...(oldType === type ? [] : [value("type", oldType, type)]), ...diffValue(oldRest, rest, "")]
    if (fields.length) result.changed.push({ id: node.id, fields })
  }

  return result
}

// Keyed Edges; a second Edge with the same key gets `#2`, so neither is lost.
export function keyedEdges(flow: Flow): Map<string, FlowEdge> {
  const map = new Map<string, FlowEdge>()
  for (const edge of flow.edges) {
    const key = edgeKey(edge)
    let unique = key
    for (let n = 2; map.has(unique); n++) unique = `${key}#${n}`
    map.set(unique, edge)
  }

  return map
}

function diffEdges(a: Flow, b: Flow, moved: string[]): FlowDiff["edges"] {
  const before = keyedEdges(a)
  const after = keyedEdges(b)
  const result: FlowDiff["edges"] = { added: [], removed: [...before].filter(([k]) => !after.has(k)).map(([, e]) => e), changed: [] }
  // The Port is part of the key, and `guessed` only says how it was set, so neither is a change.
  const fieldsOf = ({ points: _p, guessed: _g, ...rest }: FlowEdge) => rest

  for (const [key, edge] of after) {
    const old = before.get(key)
    if (!old) { result.added.push(edge); continue }
    if (!equal(old.points, edge.points)) moved.push(`edge:${key}`)
    const fields = diffValue(fieldsOf(old), fieldsOf(edge), "")
    if (fields.length) result.changed.push({ key, fields })
  }

  return result
}

const value = (path: string, before: unknown, after: unknown): FieldChange => ({ path, kind: "value", before, after })

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

const isLong = (s: unknown) => typeof s === "string" && (s.includes("\n") || s.length > LONG)

// A person reads these as text, so even a short one gets lines and marked words.
const TEXT_FIELDS = new Set(["prompt", "rubric", "question"])

const isWords = (v: unknown): v is string[] | undefined => v === undefined || (Array.isArray(v) && v.every(w => typeof w === "string"))

const join = (path: string, key: string) => (path ? `${path}.${key}` : key)

// Each changed leaf, by dotted path; a text field, or a long or multi-line string, gives line hunks instead of before and after.
export function diffValue(before: unknown, after: unknown, path: string): FieldChange[] {
  if (equal(before, after)) return []
  // A script's command reads as one line, so a changed argument is a marked word rather than `cmd[1]`.
  if (path.split(".").pop() === "cmd" && isWords(before) && isWords(after)) return [{ path, kind: "text", hunks: diffText(before?.join(" ") ?? "", after?.join(" ") ?? "") }]
  if (Array.isArray(before) && Array.isArray(after)) {
    return Array.from({ length: Math.max(before.length, after.length) }, (_, i) => diffValue(before[i], after[i], `${path}[${i}]`)).flat()
  }
  if (isObject(before) && isObject(after)) {
    const keys = [...Object.keys(after), ...Object.keys(before).filter(k => !(k in after))]

    return keys.flatMap(k => diffValue(before[k], after[k], join(path, k)))
  }
  const texts = (typeof before === "string" || before === undefined) && (typeof after === "string" || after === undefined)
  if (texts && (TEXT_FIELDS.has(path.split(".").pop()!) || isLong(before) || isLong(after))) return [{ path, kind: "text", hunks: diffText((before as string | undefined) ?? "", (after as string | undefined) ?? "") }]

  return [value(path, before, after)]
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equal(v, b[i]))
  if (isObject(a) && isObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])

    return [...keys].every(k => equal(a[k], b[k]))
  }

  return false
}

type Op<T> = { op: "same" | "add" | "del"; item: T }

// A longest-common-subsequence diff: prompts are short, so its quadratic table is cheap.
function lcs<T>(a: T[], b: T[]): Op<T>[] {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
  }
  const ops: Op<T>[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { ops.push({ op: "same", item: a[i]! }); i++; j++ }
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) ops.push({ op: "del", item: a[i++]! })
    else ops.push({ op: "add", item: b[j++]! })
  }
  while (i < a.length) ops.push({ op: "del", item: a[i++]! })
  while (j < b.length) ops.push({ op: "add", item: b[j++]! })

  return ops
}

// The line diff of two texts, in hunks with three lines of context.
export function diffText(before: string, after: string): TextHunk[] {
  const lines: TextLine[] = lcs(before === "" ? [] : before.split("\n"), after === "" ? [] : after.split("\n")).map(({ op, item }) => ({ op, text: item }))
  markWords(lines)
  const hunks: TextHunk[] = []
  const changes = lines.map((l, i) => (l.op === "same" ? -1 : i)).filter(i => i >= 0)
  let k = 0

  while (k < changes.length) {
    const from = Math.max(0, changes[k]! - CONTEXT)
    let last = changes[k]!
    while (k + 1 < changes.length && changes[k + 1]! - last <= 2 * CONTEXT) last = changes[++k]!
    k++
    const to = Math.min(lines.length, last + CONTEXT + 1)
    const before = lines.slice(0, from).filter(l => l.op !== "add").length
    const after = lines.slice(0, from).filter(l => l.op !== "del").length
    const slice = lines.slice(from, to)
    const beforeLines = slice.filter(l => l.op !== "add").length
    const afterLines = slice.filter(l => l.op !== "del").length
    hunks.push({ beforeStart: beforeLines ? before + 1 : before, beforeLines, afterStart: afterLines ? after + 1 : after, afterLines, lines: slice })
  }

  return hunks
}

// Pairs each run of deleted lines with the added lines after it, in order, and marks the words that differ.
function markWords(lines: TextLine[]): void {
  let i = 0
  while (i < lines.length) {
    if (lines[i]!.op === "same") { i++; continue }
    const dels: TextLine[] = []
    const adds: TextLine[] = []
    while (i < lines.length && lines[i]!.op !== "same") (lines[i]!.op === "del" ? dels : adds).push(lines[i++]!)
    for (const [n, del] of dels.entries()) {
      const add = adds[n]
      if (!add) break
      const [d, a] = wordRanges(del.text, add.text)
      del.changed = d
      add.changed = a
    }
  }
}

function wordRanges(before: string, after: string): [TextRange[], TextRange[]] {
  const ops = lcs(before.match(/\S+|\s+/g) ?? [], after.match(/\S+|\s+/g) ?? [])
  const ranges: [TextRange[], TextRange[]] = [[], []]
  const at = [0, 0]

  for (const { op, item } of ops) {
    const sides = op === "same" ? [0, 1] : op === "del" ? [0] : [1]
    for (const side of sides) {
      const start = at[side]!
      at[side] = start + item.length
      if (op === "same" || !/\S/.test(item)) continue
      const list = ranges[side]!
      const prev = list[list.length - 1]
      // Joins words split only by changed whitespace, so "a b" replaced reads as one range.
      if (prev && !/\S/.test((side ? after : before).slice(prev.end, start))) prev.end = start + item.length
      else list.push({ start, end: start + item.length })
    }
  }

  return ranges
}
