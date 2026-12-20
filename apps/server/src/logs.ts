import type { RunFilter, RunSummary, WatcherLevel, WatcherLine, WatcherLines } from "@fl0/db"
import type { Stamped } from "@fl0/engine"
import { maskDeep, maskSecrets } from "./mask.ts"

export type LogLevel = "all" | "warn" | "fail"

export type LogFilter = { flow?: string; run?: string; level: LogLevel; nodeType?: string; q?: string; before?: number; limit: number }

export type NodeInfo = { id: string; type: string; label?: string }

export type LogSources = {
  log: {
    runs(filter?: RunFilter): RunSummary[]
    runsWith(kinds: string[], runIds?: string[]): Set<string>
    read(runId: string): Stamped[]
    touchedSince(seq: number): { runIds: string[]; seq: number }
    lastSeq(): number
  }
  lines: WatcherLines
  // The Flow's Nodes as the Run ran them, for each line's label and type.
  nodesOf(run: RunSummary): NodeInfo[]
  // Hides every secret in text the page shows, as fl0 config would.
  mask(text: string): string
}

export type NodeLine = {
  nodeId: string
  label: string
  type: string
  state: "running" | "finished" | "failed" | "waiting"
  durationMs?: number
  costUsd: number
  attempts: number
  port?: string
  reason?: string
  // A failed Node's output, masked and cut to OUTPUT_MAX; the rest comes from /api/runs/:id/nodes/:nodeId/output.
  output?: string
  truncated?: boolean
}

export type RunGroup = Pick<RunSummary, "id" | "flowId" | "status" | "subject" | "startedAt" | "finishedAt" | "reason"> & { durationMs?: number; costUsd: number; quiet: boolean }

export type LogEntry = { kind: "run"; at: number; run: RunGroup; nodes: NodeLine[] } | { kind: "watcher"; at: number; line: WatcherLine }

export const OUTPUT_MAX = 2000
const LIMIT_MAX = 500

const LEVELS: Record<LogLevel, WatcherLevel[] | undefined> = { all: undefined, warn: ["warn", "error"], fail: ["error"] }

// A whole number a Date can hold, so a bad one never reaches SQLite or new Date().
const MAX_TIME = 8.64e15
const num = (value: string | undefined): number | undefined => {
  const n = value ? Number(value) : NaN

  return Number.isSafeInteger(n) && n >= 0 && n <= MAX_TIME ? n : undefined
}

// The query of GET /api/logs, read leniently: an unknown level is everything, a bad number is none.
export function parseLogFilter(query: Record<string, string | undefined>): LogFilter {
  const level = query.level === "warn" || query.level === "fail" ? query.level : "all"
  const limit = Math.min(Math.max(num(query.limit) ?? 50, 1), LIMIT_MAX)

  return { flow: query.flow || undefined, run: query.run || undefined, level, nodeType: query.nodeType || undefined, q: query.q?.trim().toLowerCase() || undefined, before: num(query.before), limit }
}

type Event = Stamped & { nodeId?: string; costUsd?: number; port?: string; reason?: string; output?: unknown; entry?: { kind: string; text?: string } }

// A Node's output as a person reads it: a script's stdout and stderr, else the agent's last message, else what it returned; masked.
export function nodeOutput(events: Stamped[], nodeId: string, mask: (text: string) => string = maskSecrets): string {
  const mine = (events as Event[]).filter(e => e.nodeId === nodeId)
  const logs = mine.filter(e => e.kind === "node.log").map(e => e.entry!)
  const streams = logs.filter(e => e.kind === "output").map(e => e.text ?? "")
  const said = logs.filter(e => e.kind === "text").at(-1)?.text
  const returned = mine.findLast(e => e.kind === "node.finished")?.output
  const text = streams.length ? streams.join("\n") : said ?? (returned && Object.keys(returned).length ? JSON.stringify(returned, null, 2) : "")

  return mask(text)
}

// A line for each Node the Run reached, in the order it reached them.
export function nodeLines(events: Stamped[], nodes: NodeInfo[], mask: (text: string) => string = maskSecrets): NodeLine[] {
  const info = new Map(nodes.map(n => [n.id, n]))
  const lines = new Map<string, NodeLine & { from?: number }>()

  for (const e of events as Event[]) {
    if (!e.nodeId || e.kind === "node.log") continue
    const at = Date.parse(e.at)
    let line = lines.get(e.nodeId)
    if (!line) {
      const node = info.get(e.nodeId)
      line = { nodeId: e.nodeId, label: node?.label || e.nodeId, type: node?.type ?? "unknown", state: "running", costUsd: 0, attempts: 0 }
      lines.set(e.nodeId, line)
    }
    line.costUsd += e.costUsd ?? 0
    if (e.kind === "node.started") {
      // A new visit: the line shows this one, keeping cost and attempts from the visits before.
      line.attempts++
      line.from = at
      line.state = "running"
      delete line.reason
      delete line.port
      delete line.durationMs
    } else if (e.kind === "node.finished" && line.type === "end" && (e.output as { outcome?: string } | undefined)?.outcome === "failed") {
      // The engine records an End that fails the Run as finished, with its reason in the output.
      line.state = "failed"
      line.reason = mask(String((e.output as { reason?: unknown }).reason ?? ""))
    } else if (e.kind === "node.finished" || e.kind === "node.timed-out") {
      line.state = "finished"
      // An End Node leaves on no port; an old timeout event named none, but the engine always takes the timeout port.
      const port = e.port ?? (e.kind === "node.timed-out" ? "timeout" : line.type === "end" ? undefined : "out")
      if (port) line.port = port
      if (e.kind === "node.timed-out") line.reason = mask(e.reason ?? "")
    } else if (e.kind === "node.failed") {
      line.state = "failed"
      line.reason = mask(e.reason ?? "")
    } else if (e.kind === "node.waiting") line.state = "waiting"
    if (line.from !== undefined && line.state !== "running" && line.state !== "waiting") line.durationMs = at - line.from
  }

  return [...lines.values()].map(({ from: _, ...line }) => {
    if (line.state !== "failed") return line
    const output = nodeOutput(events, line.nodeId, mask)

    return output ? { ...line, output: output.slice(0, OUTPUT_MAX), ...(output.length > OUTPUT_MAX && { truncated: true }) } : line
  })
}

function runLevel(run: RunSummary, nodes: NodeLine[], events: Stamped[]): WatcherLevel {
  if (run.status === "failed" || nodes.some(n => n.state === "failed")) return "error"
  if (run.status === "stopped" || events.some(e => e.kind === "node.retrying" || e.kind === "node.timed-out")) return "warn"

  return "info"
}

function runEntry(sources: LogSources, run: RunSummary, filter: LogFilter): LogEntry | undefined {
  const events = sources.log.read(run.id)
  const all = nodeLines(events, sources.nodesOf(run), sources.mask)
  const levels = LEVELS[filter.level]
  if (levels && !levels.includes(runLevel(run, all, events))) return undefined

  const nodes = filter.nodeType ? all.filter(n => n.type === filter.nodeType) : all
  if (filter.nodeType && !nodes.length) return undefined

  if (filter.q) {
    // Masked, so whether a Run is found never tells a hidden value.
    const haystack = [run.id, run.flowId, run.subject && sources.mask(run.subject), run.reason && sources.mask(run.reason), ...nodes.flatMap(n => [n.label, n.reason, n.output])].join("\n").toLowerCase()
    if (!haystack.includes(filter.q)) return undefined
  }

  const at = Date.parse(run.startedAt)
  const end = run.finishedAt ? Date.parse(run.finishedAt) : run.status === "running" || run.status === "waiting" ? Date.now() : undefined
  const costUsd = Math.round(all.reduce((sum, n) => sum + n.costUsd, 0) * 100) / 100
  const quiet = run.status === "succeeded" && costUsd === 0 && Boolean(run.subject?.startsWith("cron"))
  const group: RunGroup = {
    id: run.id, flowId: run.flowId, status: run.status, startedAt: run.startedAt, costUsd, quiet,
    ...(run.subject && { subject: sources.mask(run.subject) }), ...(run.finishedAt && { finishedAt: run.finishedAt }), ...(run.reason && { reason: sources.mask(run.reason) }),
    ...(end !== undefined && { durationMs: end - at }),
  }

  return { kind: "run", at, run: group, nodes }
}

// The events that make a Run a failure or a warning, besides its status; see runLevel.
const FAIL_KINDS = ["node.failed"]
const WARN_KINDS = ["node.failed", "node.retrying", "node.timed-out"]

// The Runs that may match, narrowed in the store and then on what needs no events, so only those are read.
function candidates(sources: LogSources, filter: LogFilter, runFilter: RunFilter): RunSummary[] {
  let runs = sources.log.runs({ ...runFilter, ...(filter.flow && { flowId: filter.flow }), ...(filter.run && { runId: filter.run }) })
  if (filter.level !== "all") {
    const flagged = sources.log.runsWith(filter.level === "fail" ? FAIL_KINDS : WARN_KINDS, runFilter.runIds)
    const loud = filter.level === "fail" ? ["failed"] : ["failed", "stopped"]
    runs = runs.filter(r => loud.includes(r.status) || flagged.has(r.id))
  }
  // A Node missing from its Flow shows as type unknown, so only that filter reads every Run.
  if (filter.nodeType && filter.nodeType !== "unknown") runs = runs.filter(r => sources.nodesOf(r).some(n => n.type === filter.nodeType))

  return runs
}

// Every text field masked, since a ticket key or trigger can come from outside as much as a message can.
const watcherEntry = (sources: LogSources, line: WatcherLine): LogEntry => ({ kind: "watcher", at: line.at, line: maskDeep(line, sources.mask) })

// What /ws/logs sends while live: from where it starts, each tick gives the Runs with new events, whole, and the new watcher lines, filtered.
// It reads the database rather than listening, so it sees what a fl0 watch in another process appends.
export class LogFollower {
  private seq: number
  private lineId: number

  constructor(private readonly sources: LogSources, private readonly filter: LogFilter) {
    this.seq = sources.log.lastSeq()
    this.lineId = sources.lines.lastId()
  }

  tick(): LogEntry[] {
    const { filter, sources } = this
    const touched = sources.log.touchedSince(this.seq)
    this.seq = touched.seq
    // The store narrows to the Runs this tick touched, so a tick never summarises every Run.
    const runs = touched.runIds.length ? candidates(sources, filter, { runIds: touched.runIds }) : []
    const lines = filter.nodeType ? [] : sources.lines.list({ flowId: filter.flow, runId: filter.run, levels: LEVELS[filter.level], q: filter.q, afterId: this.lineId, limit: LIMIT_MAX })
    this.lineId = Math.max(this.lineId, ...lines.map(l => l.id ?? 0))

    return [...runs.flatMap(r => runEntry(sources, r, filter) ?? []), ...lines.map(l => watcherEntry(sources, l))].sort((a, b) => b.at - a.at)
  }
}

// One page of the Logs page, newest first: each Run with its Node lines, from the events it already logs, and the watcher's own lines.
// next is the time to pass as before for the page after, when there may be one.
export function buildLogs(sources: LogSources, filter: LogFilter): { entries: LogEntry[]; next?: number } {
  const runs = candidates(sources, filter, filter.before !== undefined ? { before: filter.before } : {})
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
  // The store does the filtering, so a page is filled from matching lines however old; one more than a page tells whether there are more.
  const lineFilter = { flowId: filter.flow, runId: filter.run, levels: LEVELS[filter.level], q: filter.q }
  const lines = filter.nodeType ? [] : sources.lines.list({ ...lineFilter, ...(filter.before !== undefined && { before: filter.before }), limit: filter.limit + 1 })

  const entries: LogEntry[] = []
  let r = 0
  let l = 0
  while (entries.length < filter.limit) {
    const run = runs[r]
    const line = lines[l]
    if (!run && !line) break
    if (line && (!run || line.at > Date.parse(run.startedAt))) {
      l++
      entries.push(watcherEntry(sources, line))
      continue
    }
    r++
    const entry = runEntry(sources, run!, filter)
    if (entry) entries.push(entry)
  }

  // The next page starts strictly before the last entry's time, so every other entry at that time joins this page.
  const lastAt = entries.at(-1)?.at
  if (entries.length >= filter.limit && lastAt !== undefined) {
    const shown = new Set(entries.flatMap(e => (e.kind === "watcher" ? [e.line.id] : [])))
    const tied = filter.nodeType ? [] : sources.lines.list({ ...lineFilter, after: lastAt - 1, before: lastAt + 1, limit: LIMIT_MAX })
    for (const line of tied) if (!shown.has(line.id)) entries.push(watcherEntry(sources, line))
    for (; runs[r] && Date.parse(runs[r]!.startedAt) === lastAt; r++) {
      const entry = runEntry(sources, runs[r]!, filter)
      if (entry) entries.push(entry)
    }
    entries.sort((a, b) => b.at - a.at)
  }
  const more = r < runs.length || lines.slice(l).some(line => line.at !== lastAt) || lines.length > filter.limit

  return { entries, ...(more && entries.length && { next: entries.at(-1)!.at }) }
}
