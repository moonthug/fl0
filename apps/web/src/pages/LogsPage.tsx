import { Asterisk, CircleCheck, CircleDot, CircleUser, CircleX, Database, Eye, GitBranch, Info, Link2, Loader, Plug, Power, Scale, Search, ShieldCheck, SquareTerminal, TriangleAlert, User, Workflow, type LucideIcon } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { api, type FlowSummary } from "../lib/api.ts"
import { entryKey, fetchLogs, fetchNodeOutput, formatCost, logsSocketUrl, mergeEntries, type LogEntry, type LogPage, type NodeLine, type RunGroup, type WatcherLine } from "../lib/logs.ts"
import { formatRoute, logsHref, type LogsFilter } from "../lib/route.ts"
import { formatDuration } from "../components/RunPanel.tsx"


const NODE_TYPES = ["trigger", "agent", "script", "gate", "decision", "store", "human", "subflow", "end"]

// Full class strings, so Tailwind sees them whole (see nodes/NodeCard.tsx).
const TYPE_CHIP: Record<string, string> = {
  trigger: "bg-node-trigger", agent: "bg-node-agent", script: "bg-node-script", gate: "bg-node-gate", decision: "bg-node-decision",
  store: "bg-node-store", human: "bg-node-human", subflow: "bg-node-subflow", end: "bg-node-end",
}

const TYPE_ICON: Record<string, LucideIcon> = {
  trigger: Plug, agent: Asterisk, script: SquareTerminal, gate: ShieldCheck, decision: Scale, store: Database, human: User, subflow: Workflow, end: GitBranch,
}

const STATE_ICON: Record<NodeLine["state"], { Icon: LucideIcon; className: string }> = {
  finished: { Icon: CircleCheck, className: "size-4 shrink-0 text-success" },
  failed: { Icon: CircleX, className: "size-4 shrink-0 text-error" },
  running: { Icon: Loader, className: "size-4 shrink-0 animate-spin text-info" },
  waiting: { Icon: CircleUser, className: "size-4 shrink-0 text-warning" },
}

const RUN_ICON: Record<string, { Icon: LucideIcon; className: string }> = {
  succeeded: { Icon: CircleCheck, className: "size-4 text-success" },
  failed: { Icon: CircleX, className: "size-4 text-error" },
  running: { Icon: Loader, className: "size-4 animate-spin text-info" },
  waiting: { Icon: CircleUser, className: "size-4 text-warning" },
  stopped: { Icon: CircleDot, className: "size-4 text-base-content/60" },
}

const STATUS_BADGE: Record<string, string> = {
  succeeded: "badge badge-xs badge-success badge-soft", failed: "badge badge-xs badge-error badge-soft", running: "badge badge-xs badge-neutral",
  waiting: "badge badge-xs badge-warning badge-soft", stopped: "badge badge-xs badge-ghost",
}

const LEVEL_ICON: Record<WatcherLine["level"], { Icon: LucideIcon; className: string }> = {
  info: { Icon: Info, className: "size-4 shrink-0 text-base-content/60" },
  warn: { Icon: TriangleAlert, className: "size-4 shrink-0 text-warning" },
  error: { Icon: CircleX, className: "size-4 shrink-0 text-error" },
}

// How long the page waits before reconnecting a stream that dropped.
const RECONNECT_MS = 2000

const clock = (at: number | string) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })

const duration = (ms?: number) => (ms === undefined ? "" : ms < 10000 ? `${(ms / 1000).toFixed(1)}s` : formatDuration(ms))

// What the watcher is doing and what each Run did, newest first, filtered by the URL and following live.
export function LogsPage({ filter, onFilter, nav }: { filter: LogsFilter; onFilter(filter: LogsFilter): void; nav: ReactNode }) {
  const [entries, setEntries] = useState<LogEntry[]>([])
  const [next, setNext] = useState<number>()
  const [live, setLive] = useState(true)
  const [error, setError] = useState<string>()
  const [flows, setFlows] = useState<FlowSummary[]>([])
  const key = JSON.stringify({ ...filter, node: undefined })

  useEffect(() => void api.flows().then(setFlows, () => {}), [])

  // The filters now shown, so an answer to filters since changed is dropped rather than shown.
  const current = useRef(key)
  current.current = key

  const refresh = useCallback(async (keep: boolean) => {
    try {
      const page = await fetchLogs(filter)
      if (current.current !== key) return
      setEntries(old => (keep ? mergeEntries(page.entries, old) : page.entries))
      if (!keep) setNext(page.next)
      setError(undefined)
    } catch (err) {
      if (current.current === key) setError((err as Error).message)
    }
    // key stands for filter without the Node it picks, which doesn't change what is fetched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  useEffect(() => void refresh(false), [refresh])

  // While live, new lines come over /ws/logs; on resuming, or reconnecting after the stream dropped, what was missed is fetched first.
  const paused = useRef(false)
  const [dropped, setDropped] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!live) {
      setDropped(false)
      return void (paused.current = true)
    }
    if (paused.current) void refresh(true)
    paused.current = false
    const socket = new WebSocket(logsSocketUrl(filter))
    let retry: ReturnType<typeof setTimeout> | undefined
    let done = false
    // Shown as live again only once the stream is open.
    socket.onopen = () => setDropped(false)
    socket.onmessage = m => setEntries(old => mergeEntries((JSON.parse(String(m.data)) as LogPage).entries, old))
    socket.onclose = () => {
      if (done) return
      setDropped(true)
      retry = setTimeout(() => {
        paused.current = true
        setAttempt(n => n + 1)
      }, RECONNECT_MS)
    }

    return () => {
      done = true
      clearTimeout(retry)
      socket.close()
    }
    // key stands for filter without the Node it picks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, key, attempt])

  async function older() {
    if (next === undefined) return
    const asked = key
    const page = await fetchLogs(filter, next)
    if (current.current !== asked) return
    setEntries(old => mergeEntries(old, page.entries))
    setNext(page.next)
  }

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

function Picker({ label, value, options, all = "all", onChange }: { label: string; value?: string; options: [string, string][]; all?: string; onChange(value: string | undefined): void }) {
  return (
    <label className="select select-sm w-auto">
      <span className="label">{label}</span>
      <select aria-label={label} value={value ?? ""} onChange={e => onChange(e.target.value || undefined)}>
        <option value="">{all}</option>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
        {value && !options.some(([v]) => v === value) && <option value={value}>{value}</option>}
      </select>
    </label>
  )
}

function Time({ at }: { at: number | string }) {
  return <time className="w-20 shrink-0 font-mono text-xs text-base-content/60" dateTime={new Date(at).toISOString()}>{clock(at)}</time>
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

function NodeRow({ runId, node, picked }: { runId: string; node: NodeLine; picked: boolean }) {
  const [open, setOpen] = useState(picked)
  const [full, setFull] = useState<string>()
  const [fullFailed, setFullFailed] = useState(false)
  const ref = useRef<HTMLLIElement>(null)
  const { Icon, className } = STATE_ICON[node.state]
  const failed = node.state === "failed"

  // Picked by a link, the line opens and comes into view, even when the page already showed it.
  useEffect(() => {
    if (!picked) return
    setOpen(true)
    ref.current?.scrollIntoView?.({ block: "center" })
  }, [picked])

  return (
    <li ref={ref} data-node={node.nodeId} data-highlight={picked ? "true" : undefined} className={picked ? "rounded bg-error/10 outline outline-error/40" : ""}>
      <button type="button" className="grid w-full grid-cols-[1rem_12rem_5rem_6rem_1fr] items-center gap-3 py-1 text-left text-sm" onClick={() => failed && setOpen(o => !o)} aria-expanded={failed ? open : undefined} disabled={!failed}>
        <Icon className={className} role="img" aria-label={node.state} />
        <span className="flex min-w-0 items-center gap-2">
          <TypeChip type={node.type} />
          <span className="truncate font-medium">{node.label}</span>
        </span>
        <span className="text-right font-mono text-xs">{duration(node.durationMs)}</span>
        <span className="font-mono text-xs text-base-content/70">{formatCost(node.costUsd)} {node.attempts > 1 ? `×${node.attempts}` : node.port ? `→ ${node.port}` : ""}</span>
        <span className={failed ? "text-error" : "text-base-content/60"}>{node.reason}</span>
      </button>
      {failed && open && (node.output || full) && (
        <div className="mb-2 ml-7 rounded bg-base-200 p-2">
          <pre className="max-h-96 overflow-auto font-mono text-xs whitespace-pre-wrap">{full ?? node.output}</pre>
          {node.truncated && full === undefined && (
            <button type="button" aria-label="Show all" className="btn btn-xs btn-ghost mt-1" onClick={() => {
              setFullFailed(false)
              fetchNodeOutput(runId, node.nodeId).then(setFull).catch(() => setFullFailed(true))
            }}>show all</button>
          )}
          {fullFailed && <span role="alert" className="badge badge-error badge-sm ml-2">couldn't load the whole output</span>}
        </div>
      )}
    </li>
  )
}

function TypeChip({ type }: { type: string }) {
  const Icon = TYPE_ICON[type] ?? CircleDot

  return (
    <span className={`flex size-5 shrink-0 items-center justify-center rounded text-base-100 ${TYPE_CHIP[type] ?? "bg-base-300"}`} title={type} aria-hidden>
      <Icon className="size-3.5" strokeWidth={2.5} />
    </span>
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
