import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import type { FlowVersions } from "@fl0/db"
import { edgeKey, Flow, type FieldChange, type FlowDiff, type FlowEdge, type FlowNode, type TextHunk } from "@fl0/graph"
import type { FlowFolder } from "./flows.ts"

// One side of a diff: the Flow, and how the header names it.
export type Side = { label: string; flow: Flow }
export type SideResult = { ok: true; side: Side } | { ok: false; message: string }

type Deps = { versions: Pick<FlowVersions, "get">; folder: Pick<FlowFolder, "get">; cwd: string }

// Parsed, not validated: an old version with a dead end or an unbounded loop is still worth comparing.
async function readFlow(file: string): Promise<{ ok: true; flow: Flow } | { ok: false; message: string }> {
  try {
    const result = Flow.safeParse(JSON.parse(await readFile(file, "utf8")))

    return result.success ? { ok: true, flow: result.data } : { ok: false, message: result.error.issues[0]?.message ?? "not a Flow" }
  } catch (err) {
    return { ok: false, message: (err as Error).message }
  }
}

// Sorted keys, so the same graph hashes the same whichever way its keys were written.
const canonical = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(canonical)
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical((value as Record<string, unknown>)[k])]))
      : value

// Tells apart two graphs saved under one version number.
export const shortHash = (flow: Flow): string => createHash("sha256").update(JSON.stringify(canonical(flow))).digest("hex").slice(0, 6)

const named = (flow: Flow, note = "") => `v${flow.version} (${shortHash(flow)}${note})`

// A version from the history, a Flow file by path, or with no spec the Flow's own file in the folder.
export async function resolveSide(spec: string | undefined, id: string, { versions, folder, cwd }: Deps): Promise<SideResult> {
  if (spec === undefined) {
    const entry = await folder.get(id)
    if (!entry) return { ok: false, message: `no Flow ${id} in the folder` }
    const read = await readFlow(entry.file)
    if (!read.ok) return { ok: false, message: `${entry.file} is not a Flow: ${read.message}` }

    return { ok: true, side: { label: named(read.flow, ", its file"), flow: read.flow } }
  }
  if (/^\d+$/.test(spec)) {
    const version = versions.get(id, Number(spec))

    return version ? { ok: true, side: { label: named(version.flow), flow: version.flow } } : { ok: false, message: `${id} has no version ${spec}` }
  }
  // A version only has one graph until the history can keep two, so there is no hash to pick between yet.
  if (/^\d+·[0-9a-f]+$/.test(spec)) return { ok: false, message: `naming a version by its hash isn't possible yet: give ${spec.split("·")[0]} alone` }
  const read = await readFlow(resolve(cwd, spec))
  if (!read.ok) return { ok: false, message: `${spec} is not a Flow: ${read.message}` }

  return { ok: true, side: { label: `${spec} ${named(read.flow)}`, flow: read.flow } }
}

export type FormatOptions = { prompts?: boolean; layout?: boolean }

const SECTION = 8
const FIELD = "    "
const pad = (s: string, width: number) => (s.length < width ? s.padEnd(width) : `${s} `)
const show = (v: unknown) => (v === undefined ? "none" : JSON.stringify(v))

const counts = (hunks: TextHunk[]) => {
  const lines = hunks.flatMap(h => h.lines)

  return `+${lines.filter(l => l.op === "add").length} −${lines.filter(l => l.op === "del").length} lines`
}

const unified = (hunks: TextHunk[], indent: string) => hunks.flatMap(h => [
  `${indent}@@ -${h.beforeStart},${h.beforeLines} +${h.afterStart},${h.afterLines} @@`,
  ...h.lines.map(l => `${indent}${l.op === "same" ? " " : l.op === "add" ? "+" : "-"}${l.text}`),
])

function fieldLines(fields: FieldChange[], indent: string, opts: FormatOptions): string[] {
  // Values first, so a short change isn't lost below a long prompt.
  const ordered = [...fields.filter(f => f.kind === "value"), ...fields.filter(f => f.kind === "text")]

  return ordered.flatMap(f => f.kind === "value"
    ? [`${indent}${pad(f.path, 14)}${show(f.before)} → ${show(f.after)}`]
    : [`${indent}${pad(f.path, 14)}${counts(f.hunks)}`, ...(opts.prompts ? unified(f.hunks, `${indent}  `) : [])])
}

const firstLine = (text: string) => text.split("\n").find(l => l.trim())?.trim() ?? ""

// A decision reads as its question, so its Edges read "approved? no → give-up".
function edgeName(edge: FlowEdge, flow: Flow): string {
  const source = flow.nodes.find(n => n.id === edge.from.node)

  return `${edge.from.node}${source?.type === "decision" ? "?" : ""} ${edge.from.port} → ${edge.to.node}`
}

function nodeLine(mark: string, node: FlowNode): string {
  const end = node.type === "end" && (node.outcome !== "succeeded" || node.reason) ? `${node.outcome}${node.reason ? ` ${JSON.stringify(node.reason)}` : ""}` : ""

  return `${mark} ${pad(node.id, 14)}${pad(node.type, 5)}${end}`.trimEnd()
}

// The first line of a section carries its name; the lines after it line up under it.
function section(name: string, lines: string[]): string[] {
  return lines.map((line, i) => `${pad(i === 0 ? name : "", SECTION)}${line}`)
}

export function formatFlowDiff(id: string, a: Side, b: Side, diff: FlowDiff, opts: FormatOptions): string[] {
  const nodeById = new Map(b.flow.nodes.map(n => [n.id, n]))
  const nodes = [
    ...diff.nodes.added.map(n => nodeLine("+", n)),
    ...diff.nodes.removed.map(n => nodeLine("−", n)),
    ...diff.nodes.changed.flatMap(c => [nodeLine("~", nodeById.get(c.id)!), ...fieldLines(c.fields, FIELD, opts)]),
  ]
  const changedEdge = (key: string) => b.flow.edges.find(e => edgeKey(e) === key.replace(/#\d+$/, ""))!
  const edges = [
    ...diff.edges.added.map(e => `+ ${edgeName(e, b.flow)}`),
    ...diff.edges.removed.map(e => `− ${edgeName(e, a.flow)}`),
    ...diff.edges.changed.flatMap(c => [`~ ${edgeName(changedEdge(c.key), b.flow)}`, ...fieldLines(c.fields, FIELD, opts)]),
  ]
  // A note is read for its words, so its text hunks show without --prompts.
  const notes = [
    ...diff.notes.added.map(n => `+ note ${n.id}: ${firstLine(n.text)}`),
    ...diff.notes.removed.map(n => `− note ${n.id}: ${firstLine(n.text)}`),
    ...diff.notes.changed.flatMap(c => [`~ note ${c.id}`, ...fieldLines(c.fields, FIELD, { ...opts, prompts: true })]),
  ]
  const moved = diff.layout.moved
  const movedEdges = moved.filter(m => m.startsWith("edge:")).length
  const movedNotes = moved.filter(m => m.startsWith("note:")).length
  const movedNodes = moved.length - movedEdges - movedNotes
  const plural = (n: number, word: string) => n && `${n} ${word}${n === 1 ? "" : "s"}`
  const layout = !moved.length ? []
    : opts.layout ? [`moved ${moved.join(", ")}`]
      : [`${[plural(movedNodes, "Node"), plural(movedEdges, "Edge"), plural(movedNotes, "note")].filter(Boolean).join(" and ")} moved (--layout to list)`]

  return [
    `${id} ${a.label} → ${b.label}`,
    ...(diff.same && diff.notesSame ? ["no changes"] : []),
    ...section("Nodes", nodes),
    ...section("Edges", edges),
    ...section("Policy", fieldLines(diff.policy, "", opts)),
    ...section("Workspace", fieldLines(diff.workspace, "", opts)),
    ...section("Notes", notes),
    ...section("Layout", layout),
  ]
}
