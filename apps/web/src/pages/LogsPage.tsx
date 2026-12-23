import { CircleX, Eye, Info, Link2, Power, Search, TriangleAlert, type LucideIcon } from "lucide-react"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { api, type FlowSummary } from "../lib/api.ts"
import { entryKey, formatCost, type NodeLine, type RunGroup, type WatcherLine } from "../lib/logs.ts"
import { formatRoute, logsHref, type LogsFilter } from "../lib/route.ts"
import { useLogs } from "../lib/useLogs.ts"
import { NodeRow, Picker, RUN_ICON, STATUS_BADGE, Time, duration } from "../components/LogRows.tsx"

const NODE_TYPES = ["trigger", "agent", "script", "gate", "decision", "store", "human", "subflow", "end"]

const LEVEL_ICON: Record<WatcherLine["level"], { Icon: LucideIcon; className: string }> = {
  info: { Icon: Info, className: "size-4 shrink-0 text-base-content/60" },
  warn: { Icon: TriangleAlert, className: "size-4 shrink-0 text-warning" },
  error: { Icon: CircleX, className: "size-4 shrink-0 text-error" },
}

// What the watcher is doing and what each Run did, newest first, filtered by the URL and following live.
export function LogsPage({ filter, onFilter, nav }: { filter: LogsFilter; onFilter(filter: LogsFilter): void; nav: ReactNode }) {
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
    <div className="flex h-screen flex-col bg-base-100">
      <header className="flex items-center gap-3 border-b border-base-300 px-4 py-2">
        <span className="text-lg font-bold">fl0</span>
        {nav}
      </header>
      <div className="flex flex-wrap items-center gap-2 border-b border-base-300 px-4 py-2">
        <Picker label="Flow" value={filter.flow} options={flows.map(f => [f.id, f.name || f.id])} onChange={flow => set({ flow })} />
        <Picker label="Run" value={filter.run} options={runIds.map(id => [id, id.slice(0, 8)])} onChange={run => set({ run, node: undefined })} />
        <Picker label="Level" value={filter.level} all="everything" options={[["warn", "warnings and failures"], ["fail", "failures only"]]} onChange={level => set({ level: level as LogsFilter["level"] })} />
        <Picker label="Node type" value={filter.nodeType} options={NODE_TYPES.map(t => [t, t])} onChange={nodeType => set({ nodeType })} />
        <label className="input input-sm w-64">
          <Search className="size-4 opacity-50" aria-hidden />
          <input type="search" aria-label="Search" placeholder="search…" defaultValue={filter.q} key={filter.q} onKeyDown={e => e.key === "Enter" && set({ q: e.currentTarget.value.trim() })} onBlur={e => e.currentTarget.value.trim() !== (filter.q ?? "") && set({ q: e.currentTarget.value.trim() })} />
        </label>
        <span className="flex-1" />
        <a className="btn btn-ghost btn-xs font-mono" href={logsHref(filter)} title="A link to this view"><Link2 className="size-3.5" aria-hidden />/logs</a>
        <button type="button" aria-label="Live" aria-pressed={live} className={live ? "btn btn-sm btn-success btn-soft" : "btn btn-sm btn-ghost"} onClick={() => setLive(on => !on)} title={live ? "Following new lines; click to pause" : "Paused; click to follow"}>
          <span className={live && !dropped ? "status status-success" : live ? "status status-warning" : "status"} aria-hidden />{live && dropped ? "reconnecting" : "live"}
        </button>
      </div>
      <main className="min-h-0 flex-1 overflow-y-auto">
        {error && <div role="alert" className="alert alert-error m-4">{error}</div>}
        {!error && !entries.length && <p className="p-8 text-center text-base-content/50">Nothing logged{Object.keys(filter).length ? " for these filters" : " yet"}.</p>}
        {entries.map(entry => entry.kind === "run"
          ? <RunEntry key={`run:${entry.run.id}`} run={entry.run} nodes={entry.nodes} picked={entry.run.id === filter.run || entry.run.id.startsWith(filter.run ?? "\0") ? filter.node : undefined} />
          : <WatcherEntry key={entryKey(entry)} line={entry.line} />)}
        {next !== undefined && <div className="p-4 text-center"><button type="button" className="btn btn-sm btn-ghost" onClick={() => void older()}>Load older</button></div>}
      </main>
    </div>
  )
}

function RunEntry({ run, nodes, picked }: { run: RunGroup; nodes: NodeLine[]; picked?: string }) {
  const { Icon, className } = RUN_ICON[run.status] ?? RUN_ICON.stopped!
  const [ticket, ...title] = (run.subject ?? "").split(" ")

  if (run.quiet) {
    return (
      <section data-entry={`run:${run.id}`} className="flex items-center gap-3 border-b border-base-300 px-4 py-1.5 text-sm">
        <Time at={run.startedAt} />
        <Icon className={className} role="img" aria-label={run.status} />
        <span><b>{run.flowId}</b> <span className="text-base-content/60">· {run.subject} · nothing to do · {duration(run.durationMs)}</span></span>
        <span className="flex-1" />
        <a className="link link-hover text-xs" href={formatRoute({ page: "runs", runId: run.id })}>Open Run →</a>
      </section>
    )
  }

  return (
    <section data-entry={`run:${run.id}`} className="border-b border-base-300 px-4 py-2">
      <div className="flex items-center gap-3 text-sm">
        <Time at={run.startedAt} />
        <Icon className={className} role="img" aria-label={run.status} />
        <b>{run.flowId}</b>
        {ticket && <span className="badge badge-sm badge-neutral font-mono">{ticket}</span>}
        {title.length > 0 && <span className="truncate">{title.join(" ")}</span>}
        <span className="font-mono text-xs text-base-content/40">{run.id.slice(0, 8)}</span>
        <span className={STATUS_BADGE[run.status] ?? "badge badge-xs"}>{run.status}</span>
        <span className="flex-1" />
        <span className="font-mono text-xs text-base-content/60">{duration(run.durationMs)}</span>
        <span className="w-14 text-right font-mono text-xs text-base-content/60">{formatCost(run.costUsd)}</span>
        {/* Room for the Stop (FL0-169) and Retry (FL0-165) buttons beside the link. */}
        <a className="link link-hover text-xs font-medium" href={formatRoute({ page: "runs", runId: run.id })}>Open Run →</a>
      </div>
      {/* Only when no failed Node already says why, as when the Run itself or its End failed. */}
      {run.reason && run.status !== "succeeded" && !nodes.some(n => n.state === "failed") && <p className="mt-1 ml-[6.5rem] text-sm text-error">{run.reason}</p>}
      <ul className="mt-1 ml-[6.5rem]">
        {nodes.map(node => <NodeRow key={node.nodeId} runId={run.id} node={node} picked={node.nodeId === picked} />)}
      </ul>
    </section>
  )
}

function WatcherEntry({ line }: { line: WatcherLine }) {
  const { Icon, className } = LEVEL_ICON[line.level]
  const Group = line.kind === "start" || line.kind === "stop" ? Power : Eye

  return (
    <section data-entry="watcher" className="border-b border-base-300 px-4 py-2 text-sm">
      <div className="flex items-center gap-3">
        <Time at={line.at} />
        <Group className="size-4 text-base-content/60" aria-hidden />
        <span className="text-base-content/70">watcher</span>
      </div>
      <div className="mt-1 ml-[6.5rem] flex items-center gap-3">
        <Icon className={className} role="img" aria-label={line.level} />
        <span className="flex-1">{line.message}</span>
        {line.runId && <a className="link link-hover text-xs" href={formatRoute({ page: "runs", runId: line.runId })}>Open Run →</a>}
        <span className="font-mono text-xs text-base-content/40">{[line.flowId, line.trigger].filter(Boolean).join(" · ")}</span>
      </div>
    </section>
  )
}
