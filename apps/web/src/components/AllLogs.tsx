import { CircleX, Eye, Info, Link2, Power, Search, TriangleAlert, type LucideIcon } from "lucide-react"
import { useEffect, useMemo, useState, type MouseEvent } from "react"
import { api, type FlowSummary } from "../lib/api.ts"
import { entryKey, formatCost, type NodeLine, type RunGroup, type WatcherLine } from "../lib/logs.ts"
import { formatRoute, logsHref, type LogsFilter } from "../lib/route.ts"
import { useLogs } from "../lib/useLogs.ts"
import { NodeRow, Picker, RowHeadings, RUN_ICON, STATUS_BADGE, Time, duration, NODE_TYPES } from "./LogRows.tsx"
import { typeName } from "../nodes/typeName.ts"
import { NodeText, type NodeOf } from "./NodeName.tsx"
import { refIn } from "../lib/questions.ts"


const LEVEL_ICON: Record<WatcherLine["level"], { Icon: LucideIcon; className: string }> = {
  info: { Icon: Info, className: "size-4 shrink-0 text-base-content/60" },
  warn: { Icon: TriangleAlert, className: "size-4 shrink-0 text-warning" },
  error: { Icon: CircleX, className: "size-4 shrink-0 text-error" },
}

// What the watcher is doing and what each Run did, newest first, filtered by the URL and following live; picking a Run narrows to it.
export function AllLogs({ filter, onFilter, onPickRun }: { filter: LogsFilter; onFilter(filter: LogsFilter): void; onPickRun(runId: string): void }) {
  const [live, setLive] = useState(true)
  const [flows, setFlows] = useState<FlowSummary[]>([])
  const { entries, next, error, dropped, older } = useLogs(filter, live)

  useEffect(() => void api.flows().then(setFlows, () => {}), [])

  const set = (change: Partial<LogsFilter>) => {
    const merged: LogsFilter = { ...filter, ...change }
    onFilter(Object.fromEntries(Object.entries(merged).filter(([, v]) => v)) as LogsFilter)
  }

  const runIds = useMemo(() => [...new Set([filter.run, ...entries.flatMap(e => (e.kind === "run" ? [e.run.id] : []))].filter(Boolean) as string[])], [entries, filter.run])

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-base-100" data-all-logs>
      <div className="flex flex-wrap items-center gap-2 border-b border-base-300 px-4 py-2">
        <Picker label="Flow" value={filter.flow} options={flows.map(f => [f.id, f.name || f.id])} onChange={flow => set({ flow })} />
        <Picker label="Run" value={filter.run} options={runIds.map(id => [id, id.slice(0, 8)])} onChange={run => run && onPickRun(run)} />
        <Picker label="Level" value={filter.level} all="everything" options={[["warn", "warnings and failures"], ["fail", "failures only"]]} onChange={level => set({ level: level as LogsFilter["level"] })} />
        <Picker label="Node type" value={filter.nodeType} options={NODE_TYPES.map(t => [t, typeName(t)])} onChange={nodeType => set({ nodeType })} />
        <label className="input input-sm w-64">
          <Search className="size-4 opacity-50" aria-hidden />
          <input type="search" aria-label="Search" placeholder="search…" defaultValue={filter.q} key={filter.q} onKeyDown={e => e.key === "Enter" && set({ q: e.currentTarget.value.trim() })} onBlur={e => e.currentTarget.value.trim() !== (filter.q ?? "") && set({ q: e.currentTarget.value.trim() })} />
        </label>
        <span className="flex-1" />
        <a className="btn btn-ghost btn-xs font-mono" href={logsHref(filter)} title="A link to this view"><Link2 className="size-3.5" aria-hidden />/runs</a>
        <button type="button" aria-label="Live" aria-pressed={live} className={live ? "btn btn-sm btn-success btn-soft" : "btn btn-sm btn-ghost"} onClick={() => setLive(on => !on)} title={live ? "Following new lines; click to pause" : "Paused; click to follow"}>
          <span className={live && !dropped ? "status status-success" : live ? "status status-warning" : "status"} aria-hidden />{live && dropped ? "reconnecting" : "live"}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && <div role="alert" className="alert alert-error m-4">{error}</div>}
        {!error && !entries.length && <p className="p-8 text-center text-base-content/50">Nothing logged{Object.keys(filter).length ? " for these filters" : " yet"}.</p>}
        {entries.length > 0 && <RowHeadings className="px-2" />}
        {entries.map(entry => entry.kind === "run"
          ? <RunEntry key={`run:${entry.run.id}`} onPickRun={onPickRun} run={entry.run} nodes={entry.nodes} picked={entry.run.id === filter.run || entry.run.id.startsWith(filter.run ?? "\0") ? filter.node : undefined} />
          : <WatcherEntry key={entryKey(entry)} line={entry.line} onPickRun={onPickRun} />)}
        {next !== undefined && <div className="p-4 text-center"><button type="button" className="btn btn-sm btn-ghost" onClick={() => void older()}>Load older</button></div>}
      </div>
    </div>
  )
}

function RunEntry({ run, nodes, picked, onPickRun }: { run: RunGroup; nodes: NodeLine[]; picked?: string; onPickRun(runId: string): void }) {
  const { Icon, className } = RUN_ICON[run.status] ?? RUN_ICON.stopped!
  const nodeOf: NodeOf = id => nodes.find(n => n.nodeId === id)
  const ref = refIn(run.subject)
  const title = (run.subject ?? "").slice(ref?.length ?? 0).trim()

  if (run.quiet) {
    return (
      <section data-entry={`run:${run.id}`} className="flex items-center gap-3 border-b border-base-300 px-4 py-1.5 text-sm">
        <Time at={run.startedAt} />
        <Icon className={className} role="img" aria-label={run.status} />
        <span><b>{run.flowId}</b> <span className="text-base-content/60">· {run.subject} · nothing to do · {duration(run.durationMs)}</span></span>
        <span className="flex-1" />
        <OpenRun runId={run.id} onPickRun={onPickRun} className="link link-hover text-xs" />
      </section>
    )
  }

  return (
    <section data-entry={`run:${run.id}`} className="border-b border-base-300 px-2 py-2">
      <div className="flex items-center gap-3 rounded bg-base-200 px-2 py-1.5 text-sm">
        <Time at={run.startedAt} />
        <Icon className={className} role="img" aria-label={run.status} />
        <b>{run.flowId}</b>
        {ref && <span className="badge badge-sm badge-neutral font-mono">{ref}</span>}
        {title && <span className="truncate">{title}</span>}
        <span className="font-mono text-xs text-base-content/40">{run.id.slice(0, 8)}</span>
        <span className={STATUS_BADGE[run.status] ?? "badge badge-xs"}>{run.status}</span>
        <span className="flex-1" />
        <span className="font-mono text-xs text-base-content/60">{duration(run.durationMs)}</span>
        <span className="w-14 text-right font-mono text-xs text-base-content/60">{formatCost(run.costUsd)}</span>
        {/* Room for the Stop (FL0-169) and Retry (FL0-165) buttons beside the link. */}
        <OpenRun runId={run.id} onPickRun={onPickRun} className="link link-hover text-xs font-medium" />
      </div>
      {/* Only when no failed Node already says why, as when the Run itself or its End failed. */}
      {run.reason && run.status !== "succeeded" && !nodes.some(n => n.state === "failed") && <p className="mt-1 ml-[7.5rem] text-sm text-error"><NodeText text={run.reason} nodeOf={nodeOf} /></p>}
      <ul className="divide-y divide-base-300/60">
        {nodes.map(node => <NodeRow key={node.nodeId} runId={run.id} node={node} nodeOf={nodeOf} picked={node.nodeId === picked} />)}
      </ul>
    </section>
  )
}

function WatcherEntry({ line, onPickRun }: { line: WatcherLine; onPickRun(runId: string): void }) {
  const { Icon, className } = LEVEL_ICON[line.level]
  const Group = line.kind === "start" || line.kind === "stop" ? Power : Eye

  return (
    <section data-entry="watcher" className="flex items-center gap-3 border-b border-base-300 px-4 py-1.5 text-sm">
      <Time at={line.at} />
      <Icon className={className} role="img" aria-label={line.level} />
      <Group className="size-4 shrink-0 text-base-content/60" role="img" aria-label="watcher" />
      <span className="min-w-0 flex-1">{line.message}</span>
      <span className="font-mono text-xs text-base-content/40">{[line.flowId, line.trigger].filter(Boolean).join(" · ")}</span>
      {line.runId && <OpenRun runId={line.runId} onPickRun={onPickRun} className="link link-hover text-xs" />}
    </section>
  )
}

// A link to the Run, still one to open in a new tab, that a plain click answers by picking the Run, so the Runs page keeps its filters.
function OpenRun({ runId, onPickRun, className }: { runId: string; onPickRun(runId: string): void; className: string }) {
  const pick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    onPickRun(runId)
  }

  return <a className={className} href={formatRoute({ page: "runs", runId })} onClick={pick}>Open Run →</a>
}
