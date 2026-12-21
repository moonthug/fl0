import type { LogsFilter } from "./route.ts"

// The shapes GET /api/logs answers with; the web does not import the server.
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
  output?: string
  truncated?: boolean
}

export type RunGroup = { id: string; flowId: string; status: string; subject?: string; startedAt: string; finishedAt?: string; reason?: string; durationMs?: number; costUsd: number; quiet: boolean }

export type WatcherLine = { id?: number; at: number; level: "info" | "warn" | "error"; kind: string; flowId?: string; trigger?: string; ticket?: string; runId?: string; message: string }

export type LogEntry = { kind: "run"; at: number; run: RunGroup; nodes: NodeLine[] } | { kind: "watcher"; at: number; line: WatcherLine }

// One page of GET /api/logs; next is the cursor for the older page after it.
export type LogPage = { items: LogEntry[]; next?: string }

// What /ws/logs sends as lines arrive.
export type LiveLogs = { entries: LogEntry[] }

// The API's query for a filter; node only picks a line on the page, so it isn't sent.
export function logsQuery(filter: LogsFilter, cursor?: string): string {
  const { node: _, ...sent } = filter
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

// Each entry once, newest first: a live line can be a newer copy of a Run the page already holds.
export function mergeEntries(newer: LogEntry[], older: LogEntry[]): LogEntry[] {
  const key = entryKey
  const seen = new Set(newer.map(key))

  return [...newer, ...older.filter(e => !seen.has(key(e)))].sort((a, b) => b.at - a.at)
}

// The live stream of new lines for the same filters as the page.
export function logsSocketUrl(filter: LogsFilter): string {
  const query = logsQuery(filter).slice("/api/logs".length)

  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/logs${query}`
}

export function formatCost(usd: number): string {
  return usd ? `$${usd.toFixed(2)}` : "—"
}
