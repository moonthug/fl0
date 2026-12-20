import type { RunSummary, WatcherLevel, WatcherLine, WatcherLines } from "@fl0/db"
import type { Stamped } from "@fl0/engine"
import { maskSecrets } from "./mask.ts"

export type LogLevel = "all" | "warn" | "fail"

export type LogFilter = { flow?: string; run?: string; level: LogLevel; nodeType?: string; q?: string; before?: number; limit: number }

export type NodeInfo = { id: string; type: string; label?: string }

export type LogSources = {
  log: { runs(): RunSummary[]; read(runId: string): Stamped[]; touchedSince(seq: number): { runIds: string[]; seq: number }; lastSeq(): number }
  lines: WatcherLines
  // The Flow's Nodes as the Run ran them, for each line's label and type.
  nodesOf(run: RunSummary): NodeInfo[]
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

const num = (value: string | undefined): number | undefined => (value && Number.isFinite(Number(value)) ? Number(value) : undefined)

// The query of GET /api/logs, read leniently: an unknown level is everything, a bad number is none.
export function parseLogFilter(query: Record<string, string | undefined>): LogFilter {
  const level = query.level === "warn" || query.level === "fail" ? query.level : "all"
  const limit = Math.min(Math.max(num(query.limit) ?? 50, 1), LIMIT_MAX)

  return { flow: query.flow || undefined, run: query.run || undefined, level, nodeType: query.nodeType || undefined, q: query.q?.trim().toLowerCase() || undefined, before: num(query.before), limit }
}

type Event = Stamped & { nodeId?: string; costUsd?: number; port?: string; reason?: string; output?: unknown; entry?: { kind: string; text?: string } }

// A Node's output as a person reads it: a script's stdout and stderr, else the agent's last message, else what it returned; masked.
export function nodeOutput(events: Stamped[], nodeId: string): string {
  const mine = (events as Event[]).filter(e => e.nodeId === nodeId)
  const logs = mine.filter(e => e.kind === "node.log").map(e => e.entry!)
  const streams = logs.filter(e => e.kind === "output").map(e => e.text ?? "")
  const said = logs.filter(e => e.kind === "text").at(-1)?.text
  const returned = mine.findLast(e => e.kind === "node.finished")?.output
  const text = streams.length ? streams.join("") : said ?? (returned && Object.keys(returned).length ? JSON.stringify(returned, null, 2) : "")

  return maskSecrets(text)
}

// A line for each Node the Run reached, in the order it reached them.
export function nodeLines(events: Stamped[], nodes: NodeInfo[]): NodeLine[] {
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
      line.attempts++
      line.from ??= at
      line.state = "running"
    } else if (e.kind === "node.finished" || e.kind === "node.timed-out") {
      line.state = "finished"
      line.port = e.port ?? "out"
      if (e.kind === "node.timed-out") line.reason = e.reason
    } else if (e.kind === "node.failed") {
      line.state = "failed"
      line.reason = maskSecrets(e.reason ?? "")
    } else if (e.kind === "node.waiting") line.state = "waiting"
    if (line.from !== undefined && line.state !== "running" && line.state !== "waiting") line.durationMs = at - line.from
  }

  return [...lines.values()].map(({ from: _, ...line }) => {
    if (line.state !== "failed") return line
    const output = nodeOutput(events, line.nodeId)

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
  const all = nodeLines(events, sources.nodesOf(run))
  const levels = LEVELS[filter.level]
  if (levels && !levels.includes(runLevel(run, all, events))) return undefined

  const nodes = filter.nodeType ? all.filter(n => n.type === filter.nodeType) : all
  if (filter.nodeType && !nodes.length) return undefined

  if (filter.q) {
    const haystack = [run.id, run.flowId, run.subject, run.reason, ...nodes.flatMap(n => [n.label, n.reason])].join("\n").toLowerCase()
    if (!haystack.includes(filter.q)) return undefined
  }

  const at = Date.parse(run.startedAt)
  const end = run.finishedAt ? Date.parse(run.finishedAt) : run.status === "running" || run.status === "waiting" ? Date.now() : undefined
  const costUsd = Math.round(all.reduce((sum, n) => sum + n.costUsd, 0) * 100) / 100
  const quiet = run.status === "succeeded" && costUsd === 0 && Boolean(run.subject?.startsWith("cron"))
  const group: RunGroup = {
    id: run.id, flowId: run.flowId, status: run.status, startedAt: run.startedAt, costUsd, quiet,
    ...(run.subject && { subject: run.subject }), ...(run.finishedAt && { finishedAt: run.finishedAt }), ...(run.reason && { reason: maskSecrets(run.reason) }),
    ...(end !== undefined && { durationMs: end - at }),
  }

  return { kind: "run", at, run: group, nodes }
}

const runMatches = (run: RunSummary, filter: LogFilter) => (!filter.flow || run.flowId === filter.flow) && (!filter.run || run.id === filter.run || run.id.startsWith(filter.run))

const watcherEntry = (line: WatcherLine): LogEntry => ({ kind: "watcher", at: line.at, line: { ...line, message: maskSecrets(line.message) } })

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
    const ids = new Set(touched.runIds)
    const runs = ids.size ? sources.log.runs().filter(r => ids.has(r.id) && runMatches(r, filter)) : []
    const lines = filter.nodeType ? [] : sources.lines.list({ flowId: filter.flow, runId: filter.run, levels: LEVELS[filter.level], q: filter.q, afterId: this.lineId, limit: LIMIT_MAX })
    this.lineId = Math.max(this.lineId, ...lines.map(l => l.id ?? 0))

    return [...runs.flatMap(r => runEntry(sources, r, filter) ?? []), ...lines.map(watcherEntry)].sort((a, b) => b.at - a.at)
  }
}

// One page of the Logs page, newest first: each Run with its Node lines, from the events it already logs, and the watcher's own lines.
// next is the time to pass as before for the page after, when there may be one.
export function buildLogs(sources: LogSources, filter: LogFilter): { entries: LogEntry[]; next?: number } {
  const before = filter.before ?? Infinity
  const runs = sources.log.runs()
    .filter(r => runMatches(r, filter) && Date.parse(r.startedAt) < before)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
  // The store does the filtering, so a page is filled from matching lines however old; one more than a page tells whether there are more.
  const lines = filter.nodeType ? [] : sources.lines.list({
    flowId: filter.flow, runId: filter.run, levels: LEVELS[filter.level], q: filter.q, ...(filter.before !== undefined && { before: filter.before }), limit: filter.limit + 1,
  })

  const entries: LogEntry[] = []
  let r = 0
  let l = 0
  while (entries.length < filter.limit) {
    const run = runs[r]
    const line = lines[l]
    if (!run && !line) break
    if (line && (!run || line.at > Date.parse(run.startedAt))) {
      l++
      entries.push(watcherEntry(line))
      continue
    }
    r++
    const entry = runEntry(sources, run!, filter)
    if (entry) entries.push(entry)
  }
  const more = r < runs.length || l < lines.length

  return { entries, ...(more && entries.length && { next: entries.at(-1)!.at }) }
}
