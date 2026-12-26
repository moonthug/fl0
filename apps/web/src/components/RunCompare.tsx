import { ReactFlowProvider, type Viewport } from "@xyflow/react"
import { ArrowLeftRight, ArrowRight, CircleCheck, CircleStop, CircleUser, CircleX, Link2, Loader, Minus, TriangleAlert, X } from "lucide-react"
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { api, type RunFlow } from "../lib/api.ts"
import {
  compareRuns, deltaTone, nodeVisits, formatDelta, lineDiff, outputText, shortDuration, versionsCompareHref, versionsDiffer, versionsLabel, withLiveEvents,
  type CompareRow, type DeltaTone, type DiffLine, type NodeCompareStatus, type NodeStats, type Side, type VisitView,
} from "../lib/runCompare.ts"
import type { Part } from "../lib/attempts.ts"
import type { RunTab } from "../lib/route.ts"
import { isActive, runDurationMs } from "../lib/runList.ts"
import type { RunDetail } from "../lib/runLog.ts"
import { useRun } from "../lib/useRun.ts"
import { NodePanel } from "./NodePanel.tsx"
import { RunCanvas } from "./RunCanvas.tsx"
import { SIDE_BADGE } from "./RunList.tsx"
import { RunTabs } from "./RunTabs.tsx"

type Loaded = { run: RunDetail } & RunFlow
type State = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; a: Loaded; b: Loaded }

const SIDES = ["a", "b"] as const

// Full class strings, so Tailwind sees them whole.
const CANVASES = {
  shown: "flex min-h-0 flex-1 flex-col divide-y divide-base-300",
  hidden: "hidden",
}

async function load(id: string): Promise<Loaded> {
  const [run, flow] = await Promise.all([api.run(id), api.runFlow(id)])

  return { run, ...flow }
}

type Props = {
  ids: [string, string]
  // Logs when left out.
  tab?: RunTab
  onTab(tab: RunTab | undefined): void
  onClose(): void
}

// Two Runs, A and B: what every Node did in each and what differs on Logs, both canvases one above the other on Flow.
export function RunCompare({ ids, tab, onTab, onClose }: Props) {
  const [loaded, setLoaded] = useState<State>({ state: "loading" })
  const [picked, setPicked] = useState<string>()
  // Held here, not in the Flow tab, so switching tabs keeps where both canvases look.
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, zoom: 1 })
  // The canvases mount on the first visit to Flow, then stay, hidden on Logs, so coming back doesn't refit them.
  const [flowSeen, setFlowSeen] = useState(tab === "flow")
  useEffect(() => {
    if (tab === "flow") setFlowSeen(true)
  }, [tab])

  useEffect(() => {
    let live = true
    Promise.all(ids.map(load))
      // Rows match Nodes by id, which means nothing across two Flows.
      .then(([a, b]): State => (a!.run.flowId !== b!.run.flowId ? { state: "error", message: "these Runs are of two different Flows" } : { state: "ready", a: a!, b: b! }))
      .catch((err: Error): State => ({ state: "error", message: err.message }))
      .then(next => live && setLoaded(next))

    return () => { live = false }
  }, [ids[0], ids[1]])

  // The canvases follow each Run's socket, so the headers, table and outputs follow the same Events.
  const liveA = useRun(ids[0]).events
  const liveB = useRun(ids[1]).events
  const runA = useMemo(() => (loaded.state === "ready" ? withLiveEvents(loaded.a.run, liveA) : undefined), [loaded, liveA])
  const runB = useMemo(() => (loaded.state === "ready" ? withLiveEvents(loaded.b.run, liveB) : undefined), [loaded, liveB])
  const rows = useMemo(() => (loaded.state === "ready" && runA && runB ? compareRuns(runA, runB, loaded.a.flow, loaded.b.flow) : []), [loaded, runA, runB])

  const endCompare = <button type="button" className="btn btn-sm shrink-0 gap-1" onClick={onClose}><X size={14} aria-hidden />end compare</button>

  if (loaded.state === "loading") return <div className="grid min-h-0 flex-1 place-items-center"><span className="loading loading-spinner" aria-label="Loading the Runs" /></div>
  if (loaded.state === "error") {
    return (
      <div className="grid min-h-0 flex-1 place-items-center">
        <p role="alert" className="flex items-center gap-2 text-sm text-error">
          Could not compare: {loaded.message}
          {endCompare}
        </p>
      </div>
    )
  }

  const a = { ...loaded.a, run: runA! }
  const b = { ...loaded.b, run: runB! }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" role="region" aria-label="Compare Runs">
      <div className="flex items-center gap-2 overflow-x-auto whitespace-nowrap border-b border-base-300 px-4 py-2 text-sm">
        <RunHeader side="a" run={a.run} />
        <ArrowLeftRight size={14} className="shrink-0 text-base-content/50" aria-hidden />
        <RunHeader side="b" run={b.run} />
        <span className="flex-1" />
        {versionsDiffer(a.run, b.run) && (
          <span className="badge badge-warning badge-outline shrink-0 gap-2" data-versions>
            <TriangleAlert size={12} aria-hidden />
            {versionsLabel(a.run, b.run)}
            <a className="link link-info no-underline" href={versionsCompareHref(a.run.flowId, a.run.flowVersion, b.run.flowVersion)}>
              compare versions<ArrowRight size={12} className="inline" aria-hidden />
            </a>
          </span>
        )}
        {endCompare}
      </div>

      <RunTabs tab={tab} onTab={onTab} />

      {tab !== "flow" && (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
          <CompareTable
            rows={rows} a={a.run} b={b.run} picked={picked}
            onPick={id => setPicked(p => (p === id ? undefined : id))}
            outputs={row => <NodeOutputs key={row.nodeId} row={row} a={a} b={b} />}
          />
        </div>
      )}

      {flowSeen && (
        <div className={tab === "flow" ? CANVASES.shown : CANVASES.hidden} data-canvases>
          {SIDES.map(side => {
            const it = side === "a" ? a : b

            return (
              <div key={side} className="relative flex min-h-0 flex-1 flex-col" data-pane={side}>
                <div className="flex items-center gap-2 px-3 py-1 font-mono text-sm">
                  <SideMark side={side} />
                  <span>{`${it.run.id.slice(0, 8)} · v${it.run.flowVersion}`}</span>
                  <span className="flex-1" />
                  {side === "a" && <span className="badge badge-ghost badge-sm gap-1 font-sans" title="Panning or zooming one canvas moves the other"><Link2 size={12} aria-hidden />pan &amp; zoom linked</span>}
                </div>
                <div className="flex min-h-0 flex-1">
                  {/* Each canvas keeps its own store, so fitting one doesn't move the other's Nodes. */}
                  <ReactFlowProvider>
                    <RunCanvas run={it.run} compact viewport={viewport} onViewportChange={setViewport} onPickNode={id => { setPicked(id); onTab(undefined) }} />
                  </ReactFlowProvider>
                </div>
                <span className="pointer-events-none absolute bottom-6 right-3 text-xs text-base-content/50">click a Node → its Logs row</span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function SideMark({ side }: { side: Side }) {
  return <span className={SIDE_BADGE[side === "a" ? 0 : 1]}>{side.toUpperCase()}</span>
}

function RunHeader({ side, run }: { side: Side; run: RunDetail }) {
  const duration = runDurationMs(run, Date.now())
  const cost = compareCost(run)

  // The subject shows in the list beside the Run's A or B, so the header stays one line.
  return (
    <div className="flex shrink-0 items-center gap-2 font-mono text-sm" data-run-header={side} title={run.subject}>
      <SideMark side={side} />
      <span className="font-semibold">{run.id.slice(0, 8)}</span>
      <span className="badge badge-sm badge-neutral">v{run.flowVersion}</span>
      <RunStatus status={run.status} />
      {duration !== undefined && <span className="text-base-content/60">{shortDuration(duration)}</span>}
      <span className="text-base-content/60">· ${cost.toFixed(2)}</span>
    </div>
  )
}

function compareCost(run: RunDetail): number {
  return run.events.reduce((sum, e) => sum + ((e as { costUsd?: number }).costUsd ?? 0), 0)
}

// Full class strings, so Tailwind sees them whole.
const RUN_STATUS: Record<string, string> = {
  succeeded: "flex items-center gap-1 text-success",
  failed: "flex items-center gap-1 text-error",
  waiting: "flex items-center gap-1 text-warning",
  running: "flex items-center gap-1 text-info",
}

function RunStatus({ status }: { status: string }) {
  const icon = status === "succeeded" ? <CircleCheck size={14} aria-hidden /> : status === "failed" ? <CircleX size={14} aria-hidden /> : null

  return <span className={RUN_STATUS[status] ?? "flex items-center gap-1 text-base-content/60"}>{icon}{status}</span>
}

const NODE_MARK = "size-4 shrink-0"

function NodeMark({ status }: { status: NodeCompareStatus }) {
  const label = { role: "img", "aria-label": status } as const
  switch (status) {
    case "finished": return <CircleCheck className={`${NODE_MARK} text-success`} {...label} />
    case "failed": return <CircleX className={`${NODE_MARK} text-error`} {...label} />
    case "waiting": return <CircleUser className={`${NODE_MARK} text-warning`} {...label} />
    case "running": return <Loader className={`${NODE_MARK} text-info`} {...label} />
    case "stopped": return <CircleStop className={`${NODE_MARK} text-warning`} {...label} />
    default: return <Minus className={`${NODE_MARK} text-base-content/40`} {...label} />
  }
}

const VISITS: Record<NodeCompareStatus, string> = {
  finished: "w-8 text-base-content/60",
  running: "w-8 text-base-content/60",
  waiting: "w-8 text-base-content/60",
  stopped: "w-8 text-warning",
  failed: "w-8 text-error",
  "not reached": "w-8",
}

function StatsCell({ side, stats }: { side: Side; stats: NodeStats }) {
  if (!stats.visits) {
    return <td data-side={side}><span className="flex items-center gap-2 text-base-content/40"><NodeMark status={stats.status} />not reached</span></td>
  }

  return (
    <td data-side={side}>
      <span className="flex items-center gap-3">
        <NodeMark status={stats.status} />
        <span className={VISITS[stats.status]}>×{stats.visits}</span>
        {stats.retries > 0 && <span className="text-base-content/50" title={`${stats.retries} retried`}>↻{stats.retries}</span>}
        <span className="w-12">{stats.timeMs ? shortDuration(stats.timeMs) : "—"}</span>
        <span className="w-14">{stats.costUsd ? `$${stats.costUsd.toFixed(2)}` : "—"}</span>
        {stats.port && <span className="text-base-content/50">→ {stats.port}</span>}
      </span>
    </td>
  )
}

const TONE: Record<DeltaTone, string> = {
  none: "",
  info: "text-base-content/70",
  warn: "text-warning",
  bad: "text-error",
}

// outputs is what opens under the picked row.
function CompareTable({ rows, a, b, picked, onPick, outputs }: { rows: CompareRow[]; a: RunDetail; b: RunDetail; picked?: string; onPick(nodeId: string): void; outputs(row: CompareRow): ReactNode }) {
  const pickedRef = useRef<HTMLTableRowElement>(null)
  // A Node picked on a canvas may be far down the table.
  useEffect(() => { pickedRef.current?.scrollIntoView?.({ block: "nearest" }) }, [picked])

  return (
    <table className="table table-sm font-mono">
      <thead>
        <tr>
          <th className="w-48 font-sans">Node</th>
          <th><span className="flex items-center gap-1"><SideMark side="a" />{a.id.slice(0, 8)}<span className="badge badge-xs badge-neutral">v{a.flowVersion}</span></span></th>
          <th><span className="flex items-center gap-1"><SideMark side="b" />{b.id.slice(0, 8)}<span className="badge badge-xs badge-neutral">v{b.flowVersion}</span></span></th>
          <th>Δ</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(row => {
          const tone = deltaTone(row.delta)

          const open = row.nodeId === picked

          return (
            <Fragment key={row.nodeId}>
            <tr
              ref={open ? pickedRef : undefined}
              data-node={row.nodeId}
              className={row.nodeId === picked ? "cursor-pointer bg-base-200" : "cursor-pointer hover:bg-base-200/60"}
              onClick={() => onPick(row.nodeId)}
              aria-selected={row.nodeId === picked}
            >
              <th className="font-sans font-medium">
                {/* The row takes a click; this button lets the keyboard open and close it too. */}
                <button type="button" className="text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" aria-expanded={row.nodeId === picked} onClick={e => { e.stopPropagation(); onPick(row.nodeId) }}>
                  {row.label}
                </button>
              </th>
              <StatsCell side="a" stats={row.a} />
              <StatsCell side="b" stats={row.b} />
              <td data-delta className={TONE[tone]}>
                <span className="flex items-center gap-1">
                  {row.delta.extraVisits > 0 && <TriangleAlert size={12} aria-hidden />}
                  {formatDelta(row.delta).join(" · ")}
                </span>
              </td>
            </tr>
            {open && <tr data-outputs-for={row.nodeId}><td colSpan={4} className="pb-3">{outputs(row)}</td></tr>}
            </Fragment>
          )
        })}
      </tbody>
    </table>
  )
}

// Full class strings, so Tailwind sees them whole.
const LINE: Record<DiffLine["kind"], string> = {
  same: "flex",
  removed: "flex bg-error/20",
  added: "flex bg-success/20",
}

const OUTCOME: Record<NodeCompareStatus, string> = {
  finished: "badge badge-sm badge-success badge-outline",
  failed: "badge badge-sm badge-error badge-outline",
  waiting: "badge badge-sm badge-warning badge-outline",
  running: "badge badge-sm badge-info badge-outline",
  stopped: "badge badge-sm badge-warning badge-outline",
  "not reached": "badge badge-sm badge-ghost",
}

type OutputMode = "message" | "fields"

const MODES: [OutputMode, string][] = [["message", "Last message"], ["fields", "Output fields"]]

// Full class strings, so Tailwind sees them whole.
const TOGGLE = { on: "join-item btn btn-xs btn-active", off: "join-item btn btn-xs btn-ghost" }

// What a visit shows: its last words, or its output; undefined when it has neither.
function visitText(visit: VisitView | undefined, mode: OutputMode): string | undefined {
  if (!visit) return undefined
  if (mode === "message" && visit.lastMessage) return visit.lastMessage
  // A visit that failed has no output; its last words, if any, still say what it did.
  return visit.output === undefined ? (mode === "message" ? visit.lastMessage : undefined) : outputText(visit.output)
}

// The picked Node in each Run, in the same Node panel as a Run's Logs, side by side and on the same part; each keeps its own attempt.
function NodeOutputs({ row, a, b }: { row: CompareRow; a: Loaded; b: Loaded }) {
  // Output first, as what each Run's Node gave is what a compare is for.
  const [part, setPart] = useState<Part>("output")

  return (
    <section className="grid grid-cols-2 gap-2 font-sans" aria-label="Node outputs">
      {SIDES.map(side => {
        const it = side === "a" ? a : b
        const type = row.types[side] ?? "unknown"

        return (
          <div key={side} data-side-panel={side} className="flex min-w-0 flex-col gap-1">
            <div className="flex items-center gap-2 text-sm">
              <SideMark side={side} />
              <span className="font-mono font-semibold">{it.run.id.slice(0, 8)}</span>
            </div>
            <NodePanel
              runId={it.run.id} nodeId={row.nodeId} label={row.label} type={type} flow={it.flow}
              live={isActive(it.run)} version={nodeEvents(it.run, row.nodeId)}
              part={part} onShown={(_, p) => setPart(p)}
              outputExtra={side === "b" && <OutputDiff row={row} a={a.run} b={b.run} />}
            />
          </div>
        )
      })}
    </section>
  )
}

// How many of the Run's Events are the Node's, so its panel reads its attempts again as it logs or moves on.
const nodeEvents = (run: RunDetail, nodeId: string) => run.events.filter(e => "nodeId" in e && e.nodeId === nodeId).length

// B's output against A's, at the same visit (or a Run's last, if it had fewer); the lines that differ are lit.
function OutputDiff({ row, a, b }: { row: CompareRow; a: RunDetail; b: RunDetail }) {
  const visits = useMemo(() => ({ a: nodeVisits(a.events, row.nodeId, row.types.a), b: nodeVisits(b.events, row.nodeId, row.types.b) }), [a, b, row])
  const most = Math.max(visits.a.length, visits.b.length)
  const [picked, setPicked] = useState<number>()
  const [mode, setMode] = useState<OutputMode>("message")
  const visit = picked ?? most
  // A Run that never reached the Node has no visit to show.
  const shown = { a: Math.min(visit, visits.a.length), b: Math.min(visit, visits.b.length) }
  const text = { a: visitText(visits.a[shown.a - 1], mode), b: visitText(visits.b[shown.b - 1], mode) }
  const diff = text.a === undefined && text.b === undefined ? [] : lineDiff(text.a ?? "", text.b ?? "")

  return (
    <div className="flex flex-col gap-2 border-t border-base-300 p-3" data-output-diff>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">Against A</span>
        <span className="text-sm text-base-content/50">{picked ? `visit ${picked}` : "last visit of each"}</span>
        <span className="flex-1" />
        <div role="group" aria-label="Show" className="join rounded-box border border-base-300">
          {MODES.map(([m, label]) => (
            <button key={m} type="button" className={m === mode ? TOGGLE.on : TOGGLE.off} aria-pressed={m === mode} onClick={() => setMode(m)}>{label}</button>
          ))}
        </div>
        {most > 1 && (
          <div role="group" aria-label="Visit" className="join items-center rounded-box border border-base-300">
            <span className="px-2 text-xs text-base-content/60" aria-hidden>visit</span>
            {Array.from({ length: most }, (_, i) => i + 1).map(n => (
              <button key={n} type="button" className={n === visit ? TOGGLE.on : TOGGLE.off} aria-pressed={n === visit} onClick={() => setPicked(n)}>{n}</button>
            ))}
          </div>
        )}
      </div>
      {SIDES.map(side => {
        const run = side === "a" ? a : b
        const at = shown[side]
        const v = visits[side][at - 1]

        return (
          <div key={side} className="flex flex-wrap items-center gap-2 text-sm" data-visit-head={side}>
            <SideMark side={side} />
            <span className="font-mono">{run.id.slice(0, 8)}</span>
            {v && <span className="text-base-content/60">visit {at} of {visits[side].length}</span>}
            <span className={OUTCOME[v?.status ?? "not reached"]} title={v?.reason}>{v?.reason ?? (v?.port ? `→ ${v.port}` : v?.status ?? "not reached")}</span>
            {v && text[side] === undefined && (
              <span className="flex items-center gap-1 font-mono text-base-content/50" data-no-output={side}>
                <Minus size={14} aria-hidden />no output{v.reason ? ` · ${v.reason}` : ""}
              </span>
            )}
          </div>
        )
      })}
      {diff.length > 0 && (
        <pre className="overflow-x-auto rounded-box border border-base-300 py-2 font-mono text-sm">
          {diff.map((line, i) => (
            <div key={i} className={LINE[line.kind]} data-line={line.kind}>
              <span className="w-6 shrink-0 select-none pr-2 text-right text-base-content/40" aria-hidden>{MARK[line.kind]}</span>
              <span className="whitespace-pre-wrap">{line.text}</span>
            </div>
          ))}
        </pre>
      )}
    </div>
  )
}

const MARK: Record<DiffLine["kind"], string> = { same: "", removed: "−", added: "+" }
