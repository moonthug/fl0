import { formatRoute } from "./route.ts"
import type { RunDetail, RunEventView, RunSummary } from "./runLog.ts"
import { applyEvent, emptyOverlay } from "./runOverlay.ts"

export type NodeCompareStatus = "finished" | "failed" | "waiting" | "running" | "stopped" | "not reached"

// What one Node did across one Run's visits.
export type NodeStats = {
  status: NodeCompareStatus
  // Times the Flow sent the Run to this Node; a retry is another try of the same visit.
  visits: number
  retries: number
  timeMs: number
  costUsd: number
  // From the last node.finished; undefined when no visit finished.
  output?: unknown
  // Which visit the output is from, counting from 1.
  outputVisit?: number
  port?: string
  // Why the last visit failed.
  reason?: string
}

export type Side = "a" | "b"

export type NodeDelta = {
  notReached?: Side
  // B's visits less A's.
  extraVisits: number
  costDeltaUsd: number
  timeDeltaMs: number
  statusDiffers: boolean
  // Each Run's status, so the Δ cell can say which way it differs.
  statusA: NodeCompareStatus
  statusB: NodeCompareStatus
  portDiffers: boolean
}

// Each Flow's type for the Node, which says whether its output's outcome is an End's.
export type CompareRow = { nodeId: string; label: string; a: NodeStats; b: NodeStats; delta: NodeDelta; types: { a?: string; b?: string } }

type FlowLike = { nodes: { id: string; label?: string; type?: string }[] }

type Ended = { nodeId: string; at: string; costUsd?: number; output?: unknown; port?: string; reason?: string }

// The engine logs node.finished for every End, so an End whose outcome failed says so only in its output; its reason, or "failed".
function endFailure(output: unknown, nodeType?: string): string | undefined {
  // Any other Node may return an object with an outcome field; as in the engine, only an End's means the Run's outcome.
  if (nodeType !== "end") return undefined
  if (typeof output !== "object" || output === null || (output as { outcome?: unknown }).outcome !== "failed") return undefined
  const reason = (output as { reason?: unknown }).reason

  return typeof reason === "string" && reason ? reason : "failed"
}

export function nodeStats(events: RunEventView[], nodeId: string, nodeType?: string): NodeStats {
  const stats: NodeStats = { status: "not reached", visits: 0, retries: 0, timeMs: 0, costUsd: 0 }
  let started: number | undefined
  // The engine logs node.started for each try, so the start after node.retrying is not a new visit.
  let retrying = false

  for (const e of events) {
    // run.finished has no nodeId; a Node still open then was stopped, as runOverlay settles it.
    if (e.kind === "run.finished") {
      if (stats.status === "running" || stats.status === "waiting") {
        if (started !== undefined) stats.timeMs += Date.parse(e.at) - started
        started = undefined
        stats.status = "stopped"
      }
      continue
    }
    if (e.nodeId !== nodeId) continue
    const ended = e as Ended
    const close = () => {
      if (started !== undefined) stats.timeMs += Date.parse(e.at) - started
      started = undefined
    }
    if (e.kind === "node.started") {
      // A start with the last one still open is another engine resuming a cut-off Node; when it was cut off isn't logged, so its time restarts.
      const resumed = !retrying && stats.status === "running"
      if (retrying) stats.retries++
      else if (!resumed) {
        stats.visits++
        // The port and reason are the last visit's, so a new visit starts with neither.
        stats.port = undefined
        stats.reason = undefined
      }
      retrying = false
      stats.status = "running"
      started = Date.parse(e.at)
    } else if (e.kind === "node.finished") {
      close()
      const failure = endFailure(ended.output, nodeType)
      stats.status = failure === undefined ? "finished" : "failed"
      stats.costUsd += ended.costUsd ?? 0
      stats.output = ended.output
      stats.outputVisit = stats.visits
      stats.port = ended.port
      stats.reason = failure
    } else if (e.kind === "node.timed-out") {
      // A timeout goes down the Node's timeout port; the engine logs node.failed after it only when there is no such Edge.
      close()
      stats.status = "finished"
      stats.output = { reason: ended.reason, kind: "timeout" }
      stats.outputVisit = stats.visits
      stats.port = ended.port ?? "timeout"
      stats.reason = undefined
    } else if (e.kind === "node.failed") {
      close()
      stats.status = "failed"
      stats.costUsd += ended.costUsd ?? 0
      stats.reason = ended.reason
    } else if (e.kind === "node.retrying") {
      close()
      retrying = true
      stats.costUsd += ended.costUsd ?? 0
    }
    else if (e.kind === "node.waiting") stats.status = "waiting"
  }

  return stats
}

// What one visit of a Node did: its outcome, its output, and the last thing it said.
export type VisitView = { status: NodeCompareStatus; output?: unknown; port?: string; reason?: string; lastMessage?: string }

// Each visit in order; as in nodeStats, the start after node.retrying is another try of the same visit.
// The visit (from 1) a Node's attempt (from 1, one per start, as the attempts API counts) belongs to; a retry's attempts share one.
export function visitOfAttempt(events: RunEventView[], nodeId: string, attempt: number): number | undefined {
  let starts = 0
  const at = events.findIndex(e => e.kind === "node.started" && e.nodeId === nodeId && ++starts === attempt)

  return at < 0 ? undefined : nodeVisits(events.slice(0, at + 1), nodeId).length
}

export function nodeVisits(events: RunEventView[], nodeId: string, nodeType?: string): VisitView[] {
  const visits: VisitView[] = []
  let retrying = false

  for (const e of events) {
    if (e.kind === "run.finished") {
      const last = visits.at(-1)
      if (last && (last.status === "running" || last.status === "waiting")) last.status = "stopped"
      continue
    }
    if (e.nodeId !== nodeId) continue
    const ended = e as Ended & { entry?: { kind: string; text?: string } }
    if (e.kind === "node.started") {
      // As in nodeStats, a start with the last visit still running is that visit resumed.
      if (!visits.length || (!retrying && visits.at(-1)!.status !== "running")) visits.push({ status: "running" })
      retrying = false
      continue
    }
    const visit = visits.at(-1)
    if (!visit) continue
    if (e.kind === "node.log" && ended.entry?.kind === "text" && ended.entry.text) visit.lastMessage = ended.entry.text
    else if (e.kind === "node.finished") {
      const failure = endFailure(ended.output, nodeType)
      Object.assign(visit, failure === undefined ? { status: "finished", output: ended.output, port: ended.port } : { status: "failed", reason: failure, output: ended.output })
    }
    else if (e.kind === "node.timed-out") Object.assign(visit, { status: "finished", output: { reason: ended.reason, kind: "timeout" }, port: ended.port ?? "timeout" })
    else if (e.kind === "node.failed") Object.assign(visit, { status: "failed", reason: ended.reason })
    else if (e.kind === "node.waiting") visit.status = "waiting"
    else if (e.kind === "node.retrying") retrying = true
  }

  return visits
}

// Nodes in the order a Run first reached them.
function pathOf(events: RunEventView[]): string[] {
  const seen = new Set<string>()
  for (const e of events) if (e.kind === "node.started" && e.nodeId) seen.add(e.nodeId)

  return [...seen]
}

// One row per Node of either Flow: A's path first, then B's, then Nodes neither reached.
export function compareRuns(a: RunDetail, b: RunDetail, flowA: FlowLike, flowB: FlowLike): CompareRow[] {
  const labels = new Map<string, string>()
  for (const n of [...flowB.nodes, ...flowA.nodes]) labels.set(n.id, n.label || n.id)
  const order = [...new Set([...pathOf(a.events), ...pathOf(b.events), ...flowA.nodes.map(n => n.id), ...flowB.nodes.map(n => n.id)])]

  return order.map(nodeId => {
    const types = { a: flowA.nodes.find(n => n.id === nodeId)?.type, b: flowB.nodes.find(n => n.id === nodeId)?.type }
    const sa = nodeStats(a.events, nodeId, types.a)
    const sb = nodeStats(b.events, nodeId, types.b)

    return { nodeId, label: labels.get(nodeId) ?? nodeId, a: sa, b: sb, delta: deltaOf(sa, sb), types }
  })
}

function deltaOf(a: NodeStats, b: NodeStats): NodeDelta {
  const reachedA = a.visits > 0
  const reachedB = b.visits > 0

  return {
    notReached: reachedA && !reachedB ? "b" : reachedB && !reachedA ? "a" : undefined,
    extraVisits: reachedA && reachedB ? b.visits - a.visits : 0,
    costDeltaUsd: b.costUsd - a.costUsd,
    timeDeltaMs: reachedA && reachedB ? b.timeMs - a.timeMs : 0,
    statusDiffers: reachedA && reachedB && a.status !== b.status,
    statusA: a.status,
    statusB: b.status,
    portDiffers: reachedA && reachedB && a.port !== b.port,
  }
}

// Small drifts are noise; these are what a person would call different.
const COST_NOISE_USD = 0.05
const TIME_NOISE_MS = 10_000

// The Δ cell's parts, empty when nothing much differs.
export function formatDelta(d: NodeDelta): string[] {
  if (d.notReached) return [`not reached in ${d.notReached.toUpperCase()}`]
  const parts: string[] = []
  if (d.statusDiffers) parts.push(statusPart(d))
  if (d.extraVisits) parts.push(d.extraVisits > 0 ? `${d.extraVisits} more visit${d.extraVisits === 1 ? "" : "s"}` : `${-d.extraVisits} fewer visit${d.extraVisits === -1 ? "" : "s"}`)
  if (d.portDiffers) parts.push("other port")
  if (Math.abs(d.timeDeltaMs) >= TIME_NOISE_MS) parts.push(`${d.timeDeltaMs > 0 ? "+" : "−"}${shortDuration(Math.abs(d.timeDeltaMs))}`)
  if (Math.abs(d.costDeltaUsd) >= COST_NOISE_USD) parts.push(`${d.costDeltaUsd > 0 ? "+" : "−"}$${Math.abs(d.costDeltaUsd).toFixed(2)}`)

  return parts
}

function statusPart(d: NodeDelta): string {
  if (d.statusB === "failed") return "failed in B"
  if (d.statusA === "failed") return "failed in A"

  return `${d.statusA} → ${d.statusB}`
}

export type DeltaTone = "none" | "info" | "warn" | "bad"

// How loud the Δ cell is: a Node B missed or went round more is the story; dearer is worth a look.
export function deltaTone(d: NodeDelta): DeltaTone {
  if (d.extraVisits > 0 || d.statusDiffers) return "bad"
  if (d.notReached || d.portDiffers) return "info"

  return formatDelta(d).length ? "warn" : "none"
}

export function versionsDiffer(a: RunSummary, b: RunSummary): boolean {
  if (a.flowId !== b.flowId) return true
  // The hash leaves out the version number, so either one differing means two versions.
  return a.flowVersion !== b.flowVersion || (!!a.flowHash && !!b.flowHash && a.flowHash !== b.flowHash)
}

// An edit in place keeps the version number, so then only the hashes tell the two apart.
export function versionsLabel(a: RunSummary, b: RunSummary): string {
  if (a.flowVersion === b.flowVersion && a.flowHash && b.flowHash && a.flowHash !== b.flowHash)
    return `v${a.flowVersion} · ${a.flowHash.slice(0, 6)} ≠ ${b.flowHash.slice(0, 6)}`

  return `v${a.flowVersion} ≠ v${b.flowVersion}`
}

// Where the badge sends a person to compare two versions; the Flow until FL0-178 gives versions a route of their own.
export function versionsCompareHref(flowId: string, _a: number, _b: number): string {
  return formatRoute({ page: "editor", flowId })
}

export function outputText(output: unknown): string {
  if (output === undefined) return ""

  return typeof output === "string" ? output : JSON.stringify(output, null, 2)
}

export type DiffLine = { kind: "same" | "added" | "removed"; text: string }

// Past this many cells the LCS table would stall the tab, so the middle is shown as removed then added.
const MAX_DIFF_CELLS = 1_000_000

// A line diff by longest common subsequence, after trimming the lines both share at either end.
export function lineDiff(left: string, right: string): DiffLine[] {
  const L = left.split("\n")
  const R = right.split("\n")
  let head = 0
  while (head < L.length && head < R.length && L[head] === R[head]) head++
  let tail = 0
  while (tail < L.length - head && tail < R.length - head && L[L.length - 1 - tail] === R[R.length - 1 - tail]) tail++
  const same = (lines: string[]) => lines.map((text): DiffLine => ({ kind: "same", text }))
  const l = L.slice(head, L.length - tail)
  const r = R.slice(head, R.length - tail)
  const middle = l.length * r.length > MAX_DIFF_CELLS
    ? [...l.map((text): DiffLine => ({ kind: "removed", text })), ...r.map((text): DiffLine => ({ kind: "added", text }))]
    : lcsDiff(l, r)

  return [...same(L.slice(0, head)), ...middle, ...same(L.slice(L.length - tail))]
}

function lcsDiff(l: string[], r: string[]): DiffLine[] {
  const lcs = Array.from({ length: l.length + 1 }, () => new Array<number>(r.length + 1).fill(0))
  for (let i = l.length - 1; i >= 0; i--)
    for (let j = r.length - 1; j >= 0; j--) lcs[i]![j] = l[i] === r[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)

  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < l.length && j < r.length) {
    if (l[i] === r[j]) {
      out.push({ kind: "same", text: l[i]! })
      i++
      j++
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ kind: "removed", text: l[i++]! })
    else out.push({ kind: "added", text: r[j++]! })
  }
  while (i < l.length) out.push({ kind: "removed", text: l[i++]! })
  while (j < r.length) out.push({ kind: "added", text: r[j++]! })

  return out
}

// "40s", "6m", "1h 5m": a table cell has no room for seconds on a long visit.
export function shortDuration(ms: number): string {
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)

  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}

// A fetched Run brought up to date with its socket's Events: their status, and the end from run.finished when one arrives.
export function withLiveEvents(run: RunDetail, events: RunEventView[]): RunDetail {
  if (!events.length) return run
  // The socket replays from the start, so merge by seq: nothing counted twice, nothing lost mid-replay.
  const bySeq = new Map(run.events.map(e => [e.seq, e]))
  for (const e of events) bySeq.set(e.seq, e)
  const merged = [...bySeq.values()].sort((x, y) => x.seq - y.seq)
  const finished = merged.findLast(e => e.kind === "run.finished")
  // The status by the canvas's own rules, so the header waits and resumes with it.
  const status = merged.reduce(applyEvent, emptyOverlay(run.id)).status

  return finished ? { ...run, events: merged, status, finishedAt: finished.at } : { ...run, events: merged, status }
}
