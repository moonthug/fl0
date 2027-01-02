import type { RunEventView } from "./runLog.ts"

// Where an attempt's time went: waiting for an agent slot, working, waiting on a person, waiting to retry, or waiting for a usage limit's reset.
export type SegmentKind = "queued" | "running" | "waiting" | "backoff" | "limit"
export type Segment = { kind: SegmentKind; from: number; to: number }

// One attempt of a Node; attempt counts that Node's starts in the Run, as the attempts API numbers them.
// A bar that never started (queued, then stopped) has no attempt in the attempts API, so it can't be opened.
export type Bar = { nodeId: string; attempt: number; started: boolean; from: number; to: number; segments: Segment[]; costUsd?: number; failed?: true; stopped?: true; open?: true }

// One visit of a Node: its attempts, and the child Runs it started when it is a subflow.
export type TimelineRow = { key: string; nodeId: string; visit: number; from: number; bars: Bar[]; children: string[] }

export type Marker = { kind: "limit" | "stop" | "retry"; at: number; label: string }

export type Timeline = { from: number; to: number; live: boolean; rows: TimelineRow[]; markers: Marker[]; stopped: { from: number; to: number }[] }

type Open = { row: TimelineRow; bar?: Bar; seg?: { kind: SegmentKind; from: number } }

const limitLabel = (e: { budgetUsd?: number; nodes?: Record<string, Record<string, unknown>> }) => {
  const parts = Object.entries(e.nodes ?? {}).flatMap(([node, set]) => Object.entries(set).map(([k, v]) => `${node}: ${k} ${String(v)}`))
  if (e.budgetUsd !== undefined) parts.unshift(`budget $${e.budgetUsd}`)

  return parts.join(", ") || "limits changed"
}

// Reads a Run's Events into rows of attempt bars on one time axis; now ends whatever is still going.
export function buildTimeline(events: RunEventView[], now: number): Timeline {
  const rows: TimelineRow[] = []
  const markers: Marker[] = []
  const stopped: Timeline["stopped"] = []
  const open = new Map<string, Open>()
  const timedOut = new Map<string, Bar>()
  const visits = new Map<string, number>()
  const attempts = new Map<string, number>()
  let from: number | undefined
  let ended: number | undefined
  let stoppedAt: number | undefined

  const switchTo = (o: Open, kind: SegmentKind, t: number) => {
    if (o.seg?.kind === kind) return
    if (o.seg && o.bar && t > o.seg.from) o.bar.segments.push({ kind: o.seg.kind, from: o.seg.from, to: t })
    o.seg = { kind, from: t }
  }
  const newBar = (o: Open, nodeId: string, t: number) => { o.bar = { nodeId, attempt: 0, started: false, from: t, to: t, segments: [] }; o.row.bars.push(o.bar) }
  const endBar = (o: Open, t: number, flags: Partial<Pick<Bar, "failed" | "stopped" | "open" | "costUsd">> = {}) => {
    if (!o.bar) return
    if (o.seg && t > o.seg.from) o.bar.segments.push({ kind: o.seg.kind, from: o.seg.from, to: t })
    Object.assign(o.bar, { to: t }, flags)
    o.bar = undefined
    o.seg = undefined
  }
  // Still backing off: no attempt came after the failed one, so the backoff bar ends unstarted and the failure stays on the attempt before.
  const backingOff = (o: Open) => !!o.bar && !o.bar.started && (o.seg?.kind === "backoff" || o.seg?.kind === "limit")
  const visit = (nodeId: string, t: number): Open => {
    const found = open.get(nodeId)
    if (found) return found
    const n = (visits.get(nodeId) ?? 0) + 1
    visits.set(nodeId, n)
    const row: TimelineRow = { key: `${nodeId}#${n}`, nodeId, visit: n, from: t, bars: [], children: [] }
    rows.push(row)
    const made: Open = { row }
    open.set(nodeId, made)

    return made
  }

  for (const e of events) {
    const t = Date.parse(e.at)
    from ??= t
    const id = e.nodeId
    const cost = (e as { costUsd?: number }).costUsd
    const spent = cost === undefined ? {} : { costUsd: cost }
    // Timed out with no timeout Edge: the node.failed straight after decides the outcome of the bar node.timed-out closed.
    const closed = id ? timedOut.get(id) : undefined
    if (id) timedOut.delete(id)
    if (closed && e.kind === "node.failed" && !open.has(id!)) Object.assign(closed, { failed: true }, spent)
    else if (e.kind === "node.queued" && id) {
      const o = visit(id, t)
      // Queued again after starting: the engine let it go, so that attempt ended there and the queue time is the next one's.
      if (o.bar?.started) endBar(o, t, { stopped: true })
      if (!o.bar) newBar(o, id, t)
      switchTo(o, "queued", t)
    } else if (e.kind === "node.started" && id) {
      const o = visit(id, t)
      // Started again without an end: the engine let it go, so the last attempt ended there.
      if (o.bar?.started) endBar(o, t, { stopped: true })
      if (!o.bar) newBar(o, id, t)
      attempts.set(id, (attempts.get(id) ?? 0) + 1)
      o.bar!.attempt = attempts.get(id)!
      o.bar!.started = true
      switchTo(o, "running", t)
    } else if (id && open.has(id)) {
      const o = open.get(id)!
      if (e.kind === "node.log") {
        const entry = (e as { entry?: { kind: string; runId?: string } }).entry
        if (entry?.kind === "child" && entry.runId && !o.row.children.includes(entry.runId)) o.row.children.push(entry.runId)
        if (o.seg?.kind === "queued") switchTo(o, "running", t)
      } else if (e.kind === "node.waiting") switchTo(o, "waiting", t)
      else if (e.kind === "node.answered") switchTo(o, "running", t)
      else if (e.kind === "node.retrying") {
        endBar(o, t, { failed: true, ...spent })
        newBar(o, id, t)
        switchTo(o, (e as { until?: string }).until ? "limit" : "backoff", t)
      } else if (e.kind === "node.finished" || e.kind === "node.failed" || e.kind === "node.timed-out") {
        if (e.kind === "node.timed-out" && o.bar) timedOut.set(id, o.bar)
        if (backingOff(o)) endBar(o, t)
        else endBar(o, t, { ...(e.kind === "node.failed" && { failed: true as const }), ...spent })
        open.delete(id)
      }
    } else if (e.kind === "run.limits") markers.push({ kind: "limit", at: t, label: limitLabel(e as Parameters<typeof limitLabel>[0]) })
    else if (e.kind === "run.finished") {
      const status = (e as { status?: string }).status
      const flags = status === "stopped" ? { stopped: true as const } : {}
      for (const o of open.values()) endBar(o, t, flags)
      open.clear()
      ended = t
      if (status === "stopped") {
        stoppedAt = t
        markers.push({ kind: "stop", at: t, label: (e as { reason?: string }).reason ?? "stopped" })
      }
    } else if (e.kind === "run.retried") {
      markers.push({ kind: "retry", at: t, label: `retried from ${(e as { from?: string }).from ?? "the start"}` })
      if (stoppedAt !== undefined) stopped.push({ from: stoppedAt, to: t })
      stoppedAt = undefined
      ended = undefined
    }
  }

  const live = ended === undefined
  const to = ended ?? now
  for (const o of open.values()) endBar(o, to, { open: true })

  return { from: from ?? now, to, live, rows, markers, stopped }
}

// What each kind of segment is called in the legend and tips.
export const SEGMENT_NAME: Record<SegmentKind, string> = { queued: "queued", running: "running", waiting: "a person", backoff: "backoff", limit: "usage limit" }
