import type { JsonSchema, RetryPolicy } from "@fl0/graph"
import type { Tokens } from "./runLog.ts"

// The shapes GET /api/runs/:id/nodes/:nodeId/attempts answers with; the web does not import the server.
export type AttemptLogEntry = { at: string } & (
  | { kind: "text"; text: string }
  | { kind: "tool"; id?: string; tool: string; input: string }
  | { kind: "tool-result"; id?: string; tool?: string; text: string; error?: boolean; durationMs?: number }
  | { kind: "output"; stream: "stdout" | "stderr"; text: string }
  | { kind: "child"; index: number; total: number; runId: string; status: "running" | "succeeded" | "failed" | "stopped" }
)

export type InputField = { template: string; value: string; refs: { ref: string; value: string }[] }
export type NodeInput = { fields: Record<string, InputField>; settings?: Record<string, unknown>; env?: string[]; inherited?: number }

export type Outcome = {
  kind: "finished" | "failed" | "retrying" | "running" | "waiting"
  output?: unknown
  port?: string
  reason?: string
  cause?: string
  costUsd?: number
  tokens?: Tokens
  // The attempt a `cache: "tree"` Node reused instead of running: its Run, and its number among that Node's attempts there.
  cached?: { runId: string; attempt: number }
}

export type Attempt = { attempt: number; startedAt: string; endedAt?: string; input?: NodeInput; log: { cursor?: string; entries: AttemptLogEntry[] }; outcome: Outcome }

export type LogPage = { entries: AttemptLogEntry[]; cursor?: string }

const base = (runId: string, nodeId: string) => `/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/attempts`

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path)
  if (!res.ok) throw new Error(`${path}: ${res.status}`)

  return (await res.json()) as T
}

export const fetchAttempts = (runId: string, nodeId: string) => getJson<{ items: Attempt[] }>(base(runId, nodeId)).then(r => r.items)

export const fetchAttemptLogPage = (runId: string, nodeId: string, cursor: string) => getJson<LogPage>(`${base(runId, nodeId)}?cursor=${encodeURIComponent(cursor)}`)

export type Part = "input" | "process" | "output"

// What went wrong or is going on is in the Process; a Node that finished is read for what it gave.
export const firstPart = (attempt: Attempt): Part => (attempt.outcome.kind === "finished" ? "output" : "process")

type Entry<K extends AttemptLogEntry["kind"]> = Extract<AttemptLogEntry, { kind: K }>

// One line of the Process: a tool call carries its result, so the two filter and fold together.
export type Row =
  | { kind: "text"; entry: Entry<"text"> }
  | { kind: "tool"; call: Entry<"tool">; result?: Entry<"tool-result"> }
  | { kind: "result"; entry: Entry<"tool-result"> }
  | { kind: "output"; entry: Entry<"output"> }
  | { kind: "child"; entry: Entry<"child"> }

export function processRows(entries: AttemptLogEntry[]): Row[] {
  const rows: Row[] = []
  const pending: Extract<Row, { kind: "tool" }>[] = []
  for (const entry of entries) {
    if (entry.kind === "text") rows.push({ kind: "text", entry })
    else if (entry.kind === "output") rows.push({ kind: "output", entry })
    // A subflow logs each child Run as it starts and as it ends: one row per child, at its latest.
    else if (entry.kind === "child") {
      const i = rows.findIndex(r => r.kind === "child" && r.entry.index === entry.index)
      if (i < 0) rows.push({ kind: "child", entry })
      else rows[i] = { kind: "child", entry }
    }
    else if (entry.kind === "tool") {
      // A call logged again beside its result is the same call.
      if (entry.id !== undefined && pending.some(p => p.call.id === entry.id)) continue
      const row = { kind: "tool" as const, call: entry }
      pending.push(row)
      rows.push(row)
    } else {
      const i = entry.id !== undefined ? pending.findIndex(p => p.call.id === entry.id) : pending.findIndex(p => p.call.id === undefined && (entry.tool === undefined || p.call.tool === entry.tool))
      if (i < 0) rows.push({ kind: "result", entry })
      else pending.splice(i, 1)[0]!.result = entry
    }
  }

  return rows
}

export type Filter = "all" | "said" | "tools" | "errors" | "stderr"
export const FILTERS: Filter[] = ["all", "said", "tools", "errors", "stderr"]

const isError = (row: Row) => (row.kind === "tool" && row.result?.error === true) || (row.kind === "result" && row.entry.error === true)

const PICKS: Record<Filter, (row: Row) => boolean> = {
  all: () => true,
  said: row => row.kind === "text",
  tools: row => row.kind === "tool" || row.kind === "result",
  errors: isError,
  stderr: row => row.kind === "output" && row.entry.stream === "stderr",
}

const childText = ({ index, total, status }: Entry<"child">) => `item ${index + 1} of ${total} ${status}`
const textOf = (row: Row) => (row.kind === "tool" ? `${row.call.tool} ${row.call.input}\n${row.result?.text ?? ""}` : row.kind === "child" ? childText(row.entry) : row.entry.text)

export function filterRows(rows: Row[], filter: Filter, query: string): Row[] {
  const q = query.trim().toLowerCase()

  return rows.filter(row => PICKS[filter](row) && (!q || textOf(row).toLowerCase().includes(q)))
}

export const filterCounts = (rows: Row[]): Record<Filter, number> => Object.fromEntries(FILTERS.map(f => [f, rows.filter(PICKS[f]).length])) as Record<Filter, number>

export const firstErrorIndex = (rows: Row[]) => rows.findIndex(isError)

const FOLD_OVER = 12
const HEAD = 4
const TAIL = 2
const READ = /^(read|view|read_file|readfile)$/i

export type Fold = { head: string[]; tail: string[]; hidden: number }
export type ToolRow = Extract<Row, { kind: "tool" }> & { fold?: Fold }
// What the Process draws: rows, long results folded, and runs of reads as one line.
export type Shown = Exclude<Row, { kind: "tool" }> | ToolRow | { kind: "reads"; rows: ToolRow[] }

function folded(row: Row): Exclude<Shown, { kind: "reads" }> {
  if (row.kind !== "tool" || !row.result) return row
  const lines = row.result.text.split("\n")
  if (lines.length <= FOLD_OVER) return row

  return { ...row, fold: { head: lines.slice(0, HEAD), tail: lines.slice(-TAIL), hidden: lines.length - HEAD - TAIL } }
}

const isRead = (row: Row): row is Extract<Row, { kind: "tool" }> => row.kind === "tool" && READ.test(row.call.tool) && !row.result?.error

export function foldRows(rows: Row[]): Shown[] {
  const out: Shown[] = []
  for (let i = 0; i < rows.length; i++) {
    let j = i
    while (j < rows.length && isRead(rows[j]!)) j++
    if (j - i >= 2) {
      out.push({ kind: "reads", rows: rows.slice(i, j).map(folded) as ToolRow[] })
      i = j - 1
    } else out.push(folded(rows[i]!))
  }

  return out
}

const pad = (n: number) => String(n).padStart(2, "0")

export function elapsed(ms: number): string {
  if (ms < 10_000) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`
  const s = Math.floor(ms / 1000)

  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${pad(s % 60)}s`
}

export const sinceStart = (at: string, startedAt: string) => `+${elapsed(Date.parse(at) - Date.parse(startedAt))}`

const atOf = (row: Row) => (row.kind === "tool" ? row.call.at : row.entry.at)

export function asTranscript(rows: Row[], startedAt: string): string {
  return rows.map(row => {
    const t = sinceStart(atOf(row), startedAt)
    switch (row.kind) {
      case "text": return `${t}  said: ${row.entry.text}`
      case "child": return `${t}  ${childText(row.entry)}: ${row.entry.runId}`
      case "output": return `${t}  ${row.entry.stream}: ${row.entry.text}`
      case "result": return `${t}  ${row.entry.tool ?? "tool"} result${row.entry.error ? " (error)" : ""}\n${indent(row.entry.text)}`
      case "tool": {
        const r = row.result
        const note = r?.error ? " (error)" : r?.durationMs !== undefined ? ` (${elapsed(r.durationMs)})` : ""

        return `${t}  ${row.call.tool} ${row.call.input}${note}${r ? `\n${indent(r.text)}` : ""}`
      }
    }
  }).join("\n")
}

const indent = (text: string) => text.split("\n").map(l => `  ${l}`).join("\n")

const kilo = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

export type FooterStats = { tokensIn?: string; tokensOut?: string; cacheRate?: string; spend: string; elapsed: string }

// What the attempt cost and took; tokens in counts what came from the cache too.
export function footerStats(attempt: Attempt, budgetUsd?: number, now = Date.now()): FooterStats {
  const { tokens, costUsd = 0 } = attempt.outcome
  const spend = `$${costUsd.toFixed(2)}${budgetUsd !== undefined ? ` of $${budgetUsd.toFixed(2)}` : ""}`
  const took = elapsed((attempt.endedAt ? Date.parse(attempt.endedAt) : now) - Date.parse(attempt.startedAt))
  if (!tokens) return { spend, elapsed: took }
  const tokensIn = tokens.input + tokens.cacheRead + tokens.cacheWrite

  return { tokensIn: kilo(tokensIn), tokensOut: kilo(tokens.output), cacheRate: `${tokensIn ? Math.round((tokens.cacheRead / tokensIn) * 100) : 0}%`, spend, elapsed: took }
}

const typeOf = (value: unknown) => (value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value)

// The keywords matchesSchema checks, or that say nothing about a value; any other leaves it unsure.
const CHECKED = new Set(["type", "required", "properties", "items", "enum", "description", "title", "default", "examples", "$schema", "$id"])

// Enough of JSON Schema for a Node's output; undefined when the schema asks for more than this checks and nothing it checks fails.
export function matchesSchema(value: unknown, schema: JsonSchema): boolean | undefined {
  let unsure = Object.keys(schema).some(k => !CHECKED.has(k))
  const sub = (v: unknown, s: JsonSchema) => {
    const r = matchesSchema(v, s)
    if (r === undefined) unsure = true

    return r !== false
  }
  const type = schema.type as string | string[] | undefined
  if (type !== undefined) {
    const actual = typeOf(value)
    const ok = (t: string) => t === actual || (t === "number" && actual === "integer")
    if (!(Array.isArray(type) ? type.some(ok) : ok(type))) return false
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(e => JSON.stringify(e) === JSON.stringify(value))) return false
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>
    if (Array.isArray(schema.required) && !schema.required.every(k => k in obj)) return false
    const props = (schema.properties ?? {}) as Record<string, JsonSchema>
    if (!Object.entries(props).every(([k, s]) => !(k in obj) || sub(obj[k], s))) return false
  }
  if (Array.isArray(value) && schema.items && typeof schema.items === "object" && !value.every(v => sub(v, schema.items as JsonSchema))) return false

  return unsure ? undefined : true
}

export function retryText(retry: Partial<RetryPolicy> | undefined): string {
  if (!retry?.maxAttempts || retry.maxAttempts <= 1) return "no retry"
  const { maxAttempts, intervalSec = 5, backoffRate = 2, maxDelaySec, on } = retry

  return `up to ${maxAttempts} attempts, waiting ${intervalSec}s ×${backoffRate}${maxDelaySec !== undefined ? ` (at most ${maxDelaySec}s)` : ""}${on?.length ? `, on ${on.join(", ")}` : ""}`
}

export type DiffLine = { kind: "same" | "added" | "removed"; text: string }

const lines = (text: string) => (text === "" ? [] : text.split("\n"))

// An LCS line diff, removed lines before added ones where both change, so a prompt's edits read in order.
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = lines(before)
  const b = lines(after)
  // lcs[i][j]: the longest common run of a[i..] and b[j..].
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ kind: "same", text: a[i]! }); i++; j++ }
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ kind: "removed", text: a[i++]! })
    else out.push({ kind: "added", text: b[j++]! })
  }
  while (i < a.length) out.push({ kind: "removed", text: a[i++]! })
  while (j < b.length) out.push({ kind: "added", text: b[j++]! })

  return out
}

// Counts the diff's lines; a removed run met by an added run is that many lines changed, the rest added or removed.
export function diffSummary(diff: DiffLine[]): { added: number; removed: number; changed: number } {
  const sum = { added: 0, removed: 0, changed: 0 }
  let k = 0
  while (k < diff.length) {
    if (diff[k]!.kind === "same") { k++; continue }
    let removed = 0
    let added = 0
    while (diff[k]?.kind === "removed") { removed++; k++ }
    while (diff[k]?.kind === "added") { added++; k++ }
    const changed = Math.min(removed, added)
    sum.changed += changed
    sum.removed += removed - changed
    sum.added += added - changed
  }

  return sum
}

export type RefSource = { kind: "node"; nodeId: string } | { kind: "trigger"; href?: string } | { kind: "other" }

const isUrl = (s: string | undefined): s is string => !!s && /^https?:\/\/\S+$/.test(s)

// Reads a dotted path in a JSON value, undefined where it stops.
const at = (value: unknown, path: string[]): unknown => path.reduce<unknown>((v, k) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>)[k] : undefined), value)

// Where a template ref's value came from: a Node's Output, or the trigger, linked by its own URL, else the URL beside it in the Run's trigger, else the field's trigger URL.
export function refSource(ref: string, value: string, refs: { ref: string; value: string }[] = [], trigger?: unknown): RefSource {
  const node = /^nodes\.([^.]+)\./.exec(ref)
  if (node) return { kind: "node", nodeId: node[1]! }
  if (!ref.startsWith("trigger.")) return { kind: "other" }
  if (isUrl(value)) return { kind: "trigger", href: value }
  const parent = ref.split(".").slice(1, -1)
  const fromTrigger = [at(trigger, [...parent, "url"]), at(trigger, ["url"])].find((v): v is string => typeof v === "string" && isUrl(v))
  if (fromTrigger) return { kind: "trigger", href: fromTrigger }
  const near = `${ref.slice(0, ref.lastIndexOf("."))}.url`
  const href = [near, "trigger.url"].map(r => refs.find(x => x.ref === r)?.value).find(isUrl)

  return href ? { kind: "trigger", href } : { kind: "trigger" }
}
