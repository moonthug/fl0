import { decodeCursor, encodeCursor, isWhole, type Page, type PageAsk, type RunAt, type RunFilter, type RunSummary, type WatcherLevel, type WatcherLine, type WatcherLines } from "@fl0/db"
import type { Stamped } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import { maskDeep, maskSecrets } from "./mask.ts"
import { pageAsk } from "./paging.ts"
import { withAttempts, type AttemptLine } from "./rounds.ts"

export type LogLevel = "all" | "warn" | "fail"

export type LogFilter = { flow?: string; run?: string; level: LogLevel; nodeType?: string; q?: string; cursor?: string; limit: number }

export type NodeInfo = { id: string; type: string; label?: string }

export type LogSources = {
  log: {
    runs(filter?: RunFilter): RunSummary[]
    runsAfter(filter: RunFilter, ask: PageAsk): RunAt[]
    runsWith(kinds: string[], runIds?: string[]): Set<string>
    read(runId: string): Stamped[]
    touchedSince(seq: number): { runIds: string[]; seq: number }
    lastSeq(): number
  }
  lines: WatcherLines
  // The Flow as the Run ran it, for each line's label and type and the loops it went round.
  flowOf(run: RunSummary): Flow | undefined
  // Hides every secret in text the page shows, as fl0 config would.
  mask(text: string): string
}

export type NodeLine = {
  nodeId: string
  label: string
  type: string
  state: "running" | "finished" | "failed" | "waiting"
  // When the visit the line shows started.
  startedAt?: string
  durationMs?: number
  costUsd: number
  attempts: number
  port?: string
  reason?: string
  // A failed Node's output, masked and cut to OUTPUT_MAX; the rest comes from /api/runs/:id/nodes/:nodeId/output.
  output?: string
  truncated?: boolean
  // Each start of the Node, oldest first, with its own times; only the Logs give them.
  attemptLines?: AttemptLine[]
  // Which of the loops the Run went round more than once the Node is in, from 0.
  loop?: number
}

export type RunGroup = Pick<RunSummary, "id" | "flowId" | "status" | "subject" | "startedAt" | "finishedAt" | "reason"> & { durationMs?: number; costUsd: number; quiet: boolean }

// A Run's seq is its newest event's, so the page keeps the newer of two copies.
export type LogEntry = { kind: "run"; at: number; seq?: number; run: RunGroup; nodes: NodeLine[] } | { kind: "watcher"; at: number; line: WatcherLine }

export const OUTPUT_MAX = 2000
// How many new watcher lines a live tick sends at most.
const LIMIT_MAX = 500
// Runs and lines read from the store at a time, and the Runs one page looks at before it stops, so a filter that matches little costs the same per page.
const CHUNK = 50
const SCAN_MAX = 1000

const LEVELS: Record<LogLevel, WatcherLevel[] | undefined> = { all: undefined, warn: ["warn", "error"], fail: ["error"] }

// The query of GET /api/logs, read leniently: an unknown level is everything, a bad limit the default.
export function parseLogFilter(query: Record<string, string | undefined>): LogFilter {
  const level = query.level === "warn" || query.level === "fail" ? query.level : "all"
  const { limit, cursor } = pageAsk(query)

  return { flow: query.flow || undefined, run: query.run || undefined, level, nodeType: query.nodeType || undefined, q: query.q?.trim().toLowerCase() || undefined, ...(cursor && { cursor }), limit }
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
      line.startedAt = e.at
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
  const flow = sources.flowOf(run)
  const all = withAttempts(nodeLines(events, flow?.nodes ?? [], sources.mask), events, flow, sources.mask)
  const levels = LEVELS[filter.level]
  if (levels && !levels.includes(runLevel(run, all, events))) return undefined

  const nodes = filter.nodeType ? all.filter(n => n.type === filter.nodeType) : all
  if (filter.nodeType && !nodes.length) return undefined

  if (filter.q) {
    // Masked, so whether a Run is found never tells a hidden value.
    const haystack = [run.id, run.flowId, run.subject && sources.mask(run.subject), run.reason && sources.mask(run.reason), ...nodes.flatMap(n => [n.label, n.reason, n.output, ...(n.attemptLines ?? []).map(a => a.reason)])].join("\n").toLowerCase()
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

  const seq = events.at(-1)?.seq

  return { kind: "run", at, ...(seq !== undefined && { seq }), run: group, nodes }
}

// The events that make a Run a failure or a warning, besides its status; see runLevel.
const FAIL_KINDS = ["node.failed"]
const WARN_KINDS = ["node.failed", "node.retrying", "node.timed-out"]

// The Runs that may match, narrowed on what needs no events, so only those are read.
function candidates(sources: LogSources, filter: LogFilter, runs: RunSummary[]): RunSummary[] {
  if (filter.level !== "all" && runs.length) {
    const flagged = sources.log.runsWith(filter.level === "fail" ? FAIL_KINDS : WARN_KINDS, runs.map(r => r.id))
    const loud = filter.level === "fail" ? ["failed"] : ["failed", "stopped"]
    runs = runs.filter(r => loud.includes(r.status) || flagged.has(r.id))
  }
  // A Node missing from its Flow shows as type unknown, so only that filter reads every Run.
  if (filter.nodeType && filter.nodeType !== "unknown") runs = runs.filter(r => sources.flowOf(r)?.nodes.some(n => n.type === filter.nodeType))

  return runs
}

const storeFilter = (filter: LogFilter): RunFilter => ({ ...(filter.flow && { flowId: filter.flow }), ...(filter.run && { runId: filter.run }) })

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
    const runs = touched.runIds.length ? candidates(sources, filter, sources.log.runs({ ...storeFilter(filter), runIds: touched.runIds })) : []
    const lines = filter.nodeType ? [] : sources.lines.list({ flowId: filter.flow, runId: filter.run, levels: LEVELS[filter.level], q: filter.q, afterId: this.lineId, limit: LIMIT_MAX })
    this.lineId = Math.max(this.lineId, ...lines.map(l => l.id ?? 0))

    return [...runs.flatMap(r => runEntry(sources, r, filter) ?? []), ...lines.map(l => watcherEntry(sources, l))].sort((a, b) => b.at - a.at)
  }
}

// Where a Logs page ended in each of its two lists: absent is the top, null the end, so neither list repeats or skips on the next page.
type LogPlace = { r?: string | null; l?: [number, number] | null }

const isLinePlace = (l: unknown) => l === null || (Array.isArray(l) && l.length === 2 && l.every(isWhole))
const logPlace = (cursor: string) =>
  decodeCursor<LogPlace>(cursor, (k): k is LogPlace => (k.r === undefined || k.r === null || typeof k.r === "string") && (k.l === undefined || isLinePlace(k.l)) && (k.r !== undefined || k.l !== undefined))

// The Runs that match, newest first, read from the store a chunk at a time; place is the cursor after the last one taken or passed over.
class RunStream {
  private buffer: (RunAt & { match: boolean })[] = []
  private done: boolean
  private scanned = 0
  place: string | null | undefined

  constructor(private readonly sources: LogSources, private readonly filter: LogFilter, place: string | null | undefined) {
    this.place = place
    this.done = place === null
  }

  // Out of its share of the page's reads, with Runs maybe left: the page ends here so nothing newer is skipped.
  get paused(): boolean {
    return !this.done && !this.buffer.length && this.scanned >= SCAN_MAX
  }

  peek(): RunSummary | undefined {
    for (;;) {
      if (!this.buffer.length && !this.fill()) return undefined
      const head = this.buffer[0]!
      if (head.match) return head.run
      this.buffer.shift()
      this.place = head.cursor
    }
  }

  take(): void {
    this.place = this.buffer.shift()!.cursor
  }

  private fill(): boolean {
    if (this.done || this.scanned >= SCAN_MAX) return false
    const rows = this.sources.log.runsAfter(storeFilter(this.filter), { limit: CHUNK, ...(this.place && { cursor: this.place }) })
    this.scanned += rows.length
    if (rows.length < CHUNK) this.done = true
    if (!rows.length) {
      this.place = null
      return false
    }
    const matching = new Set(candidates(this.sources, this.filter, rows.map(r => r.run)).map(r => r.id))
    this.buffer = rows.map(r => ({ ...r, match: matching.has(r.run.id) }))

    return true
  }

  // Where the next page starts: null once every Run has been read.
  get next(): string | null | undefined {
    return this.done && !this.buffer.length ? null : this.place
  }
}

// The watcher lines that match, newest first, a chunk at a time.
class LineStream {
  private buffer: WatcherLine[] = []
  private done: boolean
  place: [number, number] | null | undefined

  constructor(private readonly sources: LogSources, private readonly filter: LogFilter, place: [number, number] | null | undefined) {
    this.place = place
    // A Node type picks Nodes of Runs, and the watcher's lines have none.
    this.done = place === null || Boolean(filter.nodeType)
  }

  peek(): WatcherLine | undefined {
    if (!this.buffer.length && !this.done) {
      const { flow, run, level, q } = this.filter
      this.buffer = this.sources.lines.list({ flowId: flow, runId: run, levels: LEVELS[level], q, ...(this.place && { below: { at: this.place[0], id: this.place[1] } }), limit: CHUNK })
      if (this.buffer.length < CHUNK) this.done = true
    }

    return this.buffer[0]
  }

  take(): void {
    const line = this.buffer.shift()!
    this.place = [line.at, line.id ?? 0]
  }

  get next(): [number, number] | null | undefined {
    return this.done && !this.buffer.length ? null : this.place
  }
}

// One page of the Logs page, newest first: each Run with its Node lines, from the events it already logs, and the watcher's own lines.
// next resumes after this page in both lists, however many Runs start or lines are kept meanwhile.
export function buildLogs(sources: LogSources, filter: LogFilter): Page<LogEntry> {
  const place: LogPlace = filter.cursor === undefined ? {} : logPlace(filter.cursor)
  const runs = new RunStream(sources, filter, place.r)
  const lines = new LineStream(sources, filter, place.l)

  const items: LogEntry[] = []
  while (items.length < filter.limit) {
    const run = runs.peek()
    const line = lines.peek()
    if (runs.paused || (!run && !line)) break
    if (line && (!run || line.at > Date.parse(run.startedAt))) {
      lines.take()
      items.push(watcherEntry(sources, line))
      continue
    }
    runs.take()
    const entry = runEntry(sources, run!, filter)
    if (entry) items.push(entry)
  }

  const more = runs.paused || runs.peek() !== undefined || lines.peek() !== undefined
  const next: LogPlace = { r: runs.next, l: lines.next }

  return { items, ...(more && { next: encodeCursor(next) }) }
}
