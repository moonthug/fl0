import type { LogsFilter } from "./route.ts"

// The shapes GET /api/logs answers with; the web does not import the server.
// One start of a Node: pass is set once the Run went round its loop again, waitedMs on an engine's retry, by where a person retried the Run.
export type AttemptLine = {
  attempt: number
  startedAt: string
  durationMs?: number
  costUsd: number
  state: NodeLine["state"]
  port?: string
  reason?: string
  pass?: number
  waitedMs?: number
  by?: string
}

export type NodeLine = {
  nodeId: string
  label: string
  type: string
  state: "running" | "finished" | "failed" | "waiting"
  startedAt?: string
  durationMs?: number
  costUsd: number
  attempts: number
  port?: string
  reason?: string
  output?: string
  truncated?: boolean
  attemptLines?: AttemptLine[]
  // The loop the Node is in, of those the Run went round more than once.
  loop?: number
}

export type RunGroup = { id: string; flowId: string; status: string; subject?: string; startedAt: string; finishedAt?: string; reason?: string; durationMs?: number; costUsd: number; quiet: boolean }

export type WatcherLine = { id?: number; at: number; level: "info" | "warn" | "error"; kind: string; flowId?: string; trigger?: string; ticket?: string; runId?: string; message: string }

// A Run's seq is its newest event's, so of two copies the newer one is kept.
export type LogEntry = { kind: "run"; at: number; seq?: number; run: RunGroup; nodes: NodeLine[] } | { kind: "watcher"; at: number; line: WatcherLine }

// One page of GET /api/logs; next is the cursor for the older page after it.
export type LogPage = { items: LogEntry[]; next?: string }

// What /ws/logs sends as lines arrive.
export type LiveLogs = { entries: LogEntry[] }

// The API's query for a filter; node, its attempt and part only pick a line on the page, so they aren't sent.
export function logsQuery(filter: LogsFilter, cursor?: string): string {
  const { node: _, attempt: _attempt, part: _part, ...sent } = filter
  const params = new URLSearchParams(Object.entries(sent).filter(([, v]) => v) as [string, string][])
  if (cursor !== undefined) params.set("cursor", cursor)
  const query = params.toString()

  return query ? `/api/logs?${query}` : "/api/logs"
}

export async function fetchLogs(filter: LogsFilter, cursor?: string): Promise<LogPage> {
  const res = await fetch(logsQuery(filter, cursor))
  if (!res.ok) throw new Error(`logs: ${res.status}`)

  return res.json() as Promise<LogPage>
}

export async function fetchNodeOutput(runId: string, nodeId: string): Promise<string> {
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/output`)
  if (!res.ok) throw new Error(`output: ${res.status}`)

  return ((await res.json()) as { output: string }).output
}

// What tells entries apart: a Run by its id, a watcher line by the id the database gave it.
export const entryKey = (e: LogEntry) => (e.kind === "run" ? `run:${e.run.id}` : `w:${e.line.id ?? `${e.at}:${e.line.message}`}`)

const seqOf = (e: LogEntry) => (e.kind === "run" ? e.seq ?? -1 : -1)

// Each entry once, newest first; of two copies of a Run the one further along wins, else the one in newer.
export function mergeEntries(newer: LogEntry[], older: LogEntry[]): LogEntry[] {
  const had = new Map(older.map(e => [entryKey(e), e]))
  const seen = new Set(newer.map(entryKey))
  const kept = newer.map(e => {
    const old = had.get(entryKey(e))

    return old && seqOf(old) > seqOf(e) ? old : e
  })

  return [...kept, ...older.filter(e => !seen.has(entryKey(e)))].sort((a, b) => b.at - a.at)
}

// The live stream of new lines for the same filters as the page.
export function logsSocketUrl(filter: LogsFilter): string {
  const query = logsQuery(filter).slice("/api/logs".length)

  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/logs${query}`
}

export function formatCost(usd: number): string {
  return usd ? `$${usd.toFixed(2)}` : "—"
}
