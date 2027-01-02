import { ChevronDown, ChevronRight, CircleCheck, CircleX, Gauge, RotateCw, Square } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { api } from "../lib/api.ts"
import { formatDuration, useClock } from "../lib/duration.ts"
import type { RunEventView, RunSummary } from "../lib/runLog.ts"
import { buildTimeline, SEGMENT_NAME, type Bar, type SegmentKind, type TimelineRow } from "../lib/timeline.ts"
import { ROW, timeAxis, timelineOptions, type Lane } from "../lib/timelineChart.ts"
import { Chart } from "./Chart.tsx"
import { TypeChip } from "./TypeChip.tsx"

type FlowNode = { id: string; label?: string; type: string }

type Props = {
  run: RunSummary
  events: RunEventView[]
  flowNodes?: FlowNode[]
  // A click on one of this Run's bars opens that attempt, as a click on the Flow tab does.
  onOpen(nodeId: string, attempt: number): void
}

// A child Run as read when its subflow row is opened, and again when its parent hears it ended.
type Child = { events?: RunEventView[]; nodes?: FlowNode[]; error?: string }

// Full class strings, as Tailwind only sees those; the textures match the chart's pattern fills.
const SWATCH: Record<SegmentKind, string> = {
  queued: "border border-[#8a8a96] bg-[radial-gradient(#8a8a96_1px,transparent_1.2px)] bg-[length:4px_4px]",
  running: "bg-[var(--state-run)]",
  waiting: "bg-[var(--state-wait)]",
  backoff: "border border-[#8a8a96] bg-[repeating-linear-gradient(45deg,#8a8a96_0_1px,transparent_1px_4px)]",
  limit: "border border-[#8a8a96] bg-[repeating-linear-gradient(0deg,#8a8a96_0_1px,transparent_1px_4px)]",
}

// Only attempts that started count as tries, as the attempts API has no attempt for a bar that never started.
const tries = (row: TimelineRow) => row.bars.filter(b => b.started).length

const CHILD_POLL_MS = 5000

const MARKER_ICON = { limit: Gauge, retry: RotateCw, stop: Square } as const

// What a row's bars were, said in words for those who can't see the chart.
const barWords = (bar: Bar) =>
  `${bar.started ? `attempt ${bar.attempt}` : "never started"}: ${bar.segments.map(s => `${SEGMENT_NAME[s.kind]} ${formatDuration(s.to - s.from)}`).join(", ")}${bar.failed ? ", failed" : ""}${bar.stopped ? ", stopped" : ""}`

// Each Node attempt as a bar on the Run's time axis, split into queued, running, waiting on a person, backoff and a usage limit.
export function RunTimelineTab({ run, events, flowNodes, onOpen }: Props) {
  const live = !events.some(e => e.kind === "run.finished") || events.findLast(e => e.kind === "run.finished" || e.kind === "run.retried")?.kind === "run.retried"
  const now = useClock(live)
  const tl = useMemo(() => buildTimeline(events, now), [events, now])
  // The chart keeps its options while the page re-renders, so a new handler each render mustn't redraw it.
  const latest = useRef(onOpen)
  latest.current = onOpen
  const openAttempt = useCallback((nodeId: string, attempt: number) => latest.current(nodeId, attempt), [])
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [children, setChildren] = useState<Record<string, Child>>({})
  const toggle = (row: TimelineRow) => setOpen(o => ({ ...o, [row.key]: !o[row.key] }))

  // What the parent last heard of each child Run; a change (it ended) means its Events are read again.
  const heard = useMemo(() => {
    const status: Record<string, string> = {}
    for (const e of events) {
      const entry = e.kind === "node.log" ? (e as { entry?: { kind: string; runId?: string; status?: string } }).entry : undefined
      if (entry?.kind === "child" && entry.runId) status[entry.runId] = entry.status ?? ""
    }

    return status
  }, [events])
  const wanted = tl.rows.filter(r => open[r.key]).flatMap(r => r.children)
  const wantedKey = wanted.map(id => `${id}:${heard[id] ?? ""}`).join(",")
  // The parent status each child was read at, and which Flows were asked for; a failed read is forgotten so reopening reads again.
  const readAt = useRef<Record<string, string>>({})
  const flowAsked = useRef(new Set<string>())
  const reads = useRef<Record<string, number>>({})
  // Reads still out, so a poll waits for the last one rather than superseding it; a status change from the parent still does.
  const inFlight = useRef(new Set<string>())
  const read = (id: string, poll = false) => {
    if (poll && inFlight.current.has(id)) return
    const merge = (part: Partial<Child>) => setChildren(c => ({ ...c, [id]: { ...c[id], ...part } }))
    // Only the latest read of a child lands, so an earlier one answering late can't undo it.
    const n = (reads.current[id] ?? 0) + 1
    reads.current[id] = n
    const latest = () => reads.current[id] === n
    inFlight.current.add(id)
    api.run(id).finally(() => { if (latest()) inFlight.current.delete(id) }).then(found => latest() && merge({ events: found.events, error: undefined }), (err: Error) => {
      if (!latest()) return
      delete readAt.current[id]
      merge({ error: err.message })
    })
    if (flowAsked.current.has(id)) return
    flowAsked.current.add(id)
    api.runFlow(id).then(found => merge({ nodes: found.flow.nodes }), () => flowAsked.current.delete(id))
  }
  useEffect(() => {
    // A child folded away is forgotten, so opening it again reads it afresh.
    for (const id of Object.keys(readAt.current)) if (!wanted.includes(id)) delete readAt.current[id]
    for (const id of wanted) {
      const status = heard[id] ?? ""
      if (readAt.current[id] === status) continue
      readAt.current[id] = status
      read(id)
    }
    // wantedKey names every child wanted and what was heard of it, so reads follow it alone.
  }, [wantedKey])

  // A child still going logs nothing to its parent between its Nodes, so while its row is open it is read again every few seconds.
  const going = wanted.filter(id => { const ev = children[id]?.events; return !!ev && ev.findLast(e => e.kind === "run.finished" || e.kind === "run.retried")?.kind !== "run.finished" })
  const latestRead = useRef(read)
  latestRead.current = read
  const goingKey = going.join(",")
  useEffect(() => {
    if (!goingKey) return
    const timer = setInterval(() => { for (const id of goingKey.split(",")) latestRead.current(id, true) }, CHILD_POLL_MS)

    return () => clearInterval(timer)
  }, [goingKey])

  const named = (nodes: FlowNode[] | undefined, id: string) => nodes?.find(n => n.id === id)

  // The rows shown: the Run, its visits, and under each open subflow row its child Runs' visits.
  type Shown = { lane: Lane; row?: TimelineRow; depth: number; type?: string; error?: string }
  const shown: Shown[] = [{ lane: { key: "run", name: "Run", bars: [], run: true }, depth: 0 }]
  for (const row of tl.rows) {
    const node = named(flowNodes, row.nodeId)
    shown.push({ lane: { key: row.key, name: node?.label ?? row.nodeId, bars: row.bars, clickable: true }, row, depth: 0, type: node?.type })
    if (!open[row.key]) continue
    for (const id of row.children) {
      const child = children[id]
      if (!child?.events) {
        shown.push({ lane: { key: `${id}/`, name: child?.error ? "Could not load" : "Loading…", bars: [] }, depth: 1, error: child?.error })
        continue
      }
      for (const r of buildTimeline(child.events, now).rows) {
        const n = named(child.nodes, r.nodeId)
        shown.push({ lane: { key: `${id}/${r.key}`, name: n?.label ?? r.nodeId, bars: r.bars }, row: r, depth: 1, type: n?.type })
      }
    }
  }

  const lanes = shown.map(s => s.lane)
  const key = lanes.map(l => l.key).join("|")
  // The lanes are made afresh each render but change only with their keys, the Timeline or a child Run read.
  const options = useMemo(() => timelineOptions(lanes, tl, openAttempt), [key, tl, children, openAttempt])
  const status = live ? "running" : run.status
  const axis = useMemo(() => timeAxis(tl), [tl])

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="flex flex-wrap items-center gap-3 border-b border-base-300 px-4 py-2 text-xs text-base-content/70" aria-label="Legend">
        {(Object.keys(SEGMENT_NAME) as SegmentKind[]).map(kind => (
          <span key={kind} className="flex items-center gap-1.5"><span className={`inline-block h-2.5 w-[22px] rounded-[3px] ${SWATCH[kind]}`} aria-hidden />{SEGMENT_NAME[kind]}</span>
        ))}
        <span className="h-4 border-l border-base-300" aria-hidden />
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-[22px] rounded-[3px] bg-[var(--state-run)] shadow-[inset_-3px_0_0_var(--state-fail)]" aria-hidden />failed</span>
        <span className="flex items-center gap-1.5"><span className="inline-block size-2.5 bg-[#8a8a96]" aria-hidden />stopped</span>
        <span className="ml-auto flex items-center gap-3">
          <span className="flex items-center gap-1"><Gauge size={12} aria-hidden />limit</span>
          <span className="flex items-center gap-1"><RotateCw size={12} aria-hidden />retried</span>
          <span className="flex items-center gap-1"><Square size={12} aria-hidden />stop</span>
        </span>
      </div>
      <div className="flex min-w-0">
        <ul className="w-[250px] shrink-0 border-r border-base-300 pt-8 text-sm">
          {shown.map(({ lane, row, depth, type, error }) => (
            <li key={lane.key} data-lane={lane.key} title={error} className={`flex items-center gap-2 pr-2 ${lane.run ? "font-semibold" : ""} ${depth ? "ml-3 border-l border-base-300 pl-[34px]" : "pl-3"}`} style={{ height: ROW }}>
              {lane.run
                ? <>
                    {status === "running" ? <span className="loading loading-spinner loading-xs" aria-label="running" /> : status === "succeeded" ? <CircleCheck size={16} className="text-success" aria-label="succeeded" /> : <CircleX size={16} className="text-error" aria-label={status} />}
                    <span>Run</span>
                    <span className="ml-auto font-mono text-xs">{formatDuration(tl.to - tl.from)}</span>
                  </>
                : <>
                    {row && row.children.length > 0 && depth === 0
                      ? <button type="button" className="btn btn-ghost btn-xs -ml-2 px-0.5" aria-expanded={!!open[row.key]} aria-label={`Show ${lane.name}'s child Runs`} onClick={() => toggle(row)}>
                          {open[row.key] ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                        </button>
                      : null}
                    {type && <TypeChip type={type} />}
                    <span className="truncate">{lane.name}</span>
                    {row && (tries(row) > 1
                      ? <span className="ml-auto shrink-0 text-xs text-warning">↳ {tries(row)} tries</span>
                      : <span className="ml-auto shrink-0 text-xs text-base-content/50">#{row.visit}</span>)}
                    {row && <span className="sr-only">{row.bars.map(barWords).join("; ")}</span>}
                  </>}
            </li>
          ))}
        </ul>
        <div className="min-w-0 flex-1">
          <div data-axis className="relative h-8 text-xs text-base-content/60">
            {axis.ticks.map((t, i) => (
              // The first and last ticks align inward, so their labels stay inside the axis.
              <span key={i} data-tick className={`absolute top-2 whitespace-nowrap font-mono ${i === 0 ? "pl-1" : i === axis.ticks.length - 1 ? "-translate-x-full pr-1" : "-translate-x-1/2"}`} style={{ left: `${t.pct}%` }}>{t.label}</span>
            ))}
            {axis.markers.map((m, i) => {
              const Icon = MARKER_ICON[m.kind]

              return (
                <span key={i} role="img" aria-label={`${m.kind}: ${m.label}`} title={`${m.label} · ${formatDuration(m.at - tl.from)}`} className="absolute top-1.5 flex size-5 -translate-x-1/2 items-center justify-center rounded-full border border-base-content/20 bg-base-300 text-base-content" style={{ left: `${m.pct}%` }}>
                  <Icon size={11} aria-hidden />
                </span>
              )
            })}
            {axis.now !== undefined && <span className="absolute top-0 bottom-0 w-[1.5px] bg-base-content" style={{ left: `${axis.now}%` }} aria-label="now" />}
          </div>
          <Chart options={options} height={(options.chart?.height as number) ?? 0} label="Where this Run's time went, each Node attempt as a bar" interactive />
        </div>
      </div>
    </div>
  )
}
