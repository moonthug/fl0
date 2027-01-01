import { Search } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { elapsed, filterCounts, filterRows, firstErrorIndex, FILTERS, foldRows, footerStats, processRows, sinceStart, type Attempt, type AttemptLogEntry, type Filter, type Row, type Shown, type ToolRow } from "../../lib/attempts.ts"
import { formatRoute, nodeLink } from "../../lib/route.ts"

const CHILD_BADGE = { running: "badge badge-info badge-xs", succeeded: "badge badge-success badge-xs", failed: "badge badge-error badge-xs", stopped: "badge badge-ghost badge-xs" }
import type { TypeParts } from "../NodePanel.tsx"

// entries is the attempt's log as read so far, its later pages included; following says the Node is still going.
type Props = { nodeId: string; attempt: Attempt; entries: AttemptLogEntry[]; hasMore: boolean; onLoadMore(): Promise<void>; error?: string; onRetry(): Promise<void>; following: boolean; parts: TypeParts; budgetUsd?: number }

const FILTER_LABEL: Record<Filter, string> = { all: "all", said: "said", tools: "tools", errors: "errors", stderr: "stderr" }

// What the attempt did, in order, with its time since the attempt started.
export function ProcessPart({ nodeId, attempt, entries, hasMore, onLoadMore, error, onRetry, following, parts, budgetUsd }: Props) {
  const [filter, setFilter] = useState<Filter>("all")
  const [query, setQuery] = useState("")
  const [unseen, setUnseen] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const errorRow = useRef<HTMLLIElement>(null)
  const atBottom = useRef(true)

  const rows = processRows(entries)
  const counts = filterCounts(rows)
  const shown = foldRows(filterRows(rows, filter, query))
  const firstError = rows[firstErrorIndex(rows)]

  // Opens at the first error, which is what a failed Node is opened for, once it has been read.
  const atError = useRef(false)
  useEffect(() => {
    if (atError.current || following || !errorRow.current) return
    atError.current = true
    errorRow.current.scrollIntoView({ block: "center" })
  })
  // A Node still going opens at its newest line.
  useLayoutEffect(() => {
    if (following && list.current) list.current.scrollTop = list.current.scrollHeight
    // Only on open; after that new lines decide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A running Node follows its newest line, unless scrolled up to read, when the new lines are counted instead.
  const seen = useRef(rows.length)
  useLayoutEffect(() => {
    const added = rows.length - seen.current
    seen.current = rows.length
    if (added <= 0 || !following) return
    if (atBottom.current && list.current) list.current.scrollTop = list.current.scrollHeight
    else setUnseen(n => n + added)
  }, [rows.length, following])

  const onScroll = () => {
    const el = list.current
    if (!el) return
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8
    if (atBottom.current) setUnseen(0)
  }
  const toBottom = () => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight
    atBottom.current = true
    setUnseen(0)
  }
  const toError = () => {
    setFilter("all")
    setQuery("")
    requestAnimationFrame(() => errorRow.current?.scrollIntoView({ block: "center" }))
  }

  const isFirstError = (row: Row | ToolRow) => firstError !== undefined && (row.kind === "tool" ? firstError.kind === "tool" && firstError.call === row.call : row === firstError)
  const stats = footerStats(attempt, budgetUsd)
  const exitCode = parts.exitCode && attempt.outcome.output && typeof attempt.outcome.output === "object" ? (attempt.outcome.output as { exitCode?: number }).exitCode : undefined

  return (
    <div className="relative flex flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b border-base-300 px-3 py-2">
        {FILTERS.filter(f => f === "all" || f === filter || counts[f] > 0).map(f => (
          <button key={f} type="button" aria-pressed={f === filter} className={f === filter ? "btn btn-xs rounded-full btn-outline btn-primary" : "btn btn-xs rounded-full btn-ghost"} onClick={() => setFilter(f)}>
            {FILTER_LABEL[f]} {counts[f]}
          </button>
        ))}
        {firstError && <button type="button" className="btn btn-xs rounded-full btn-outline btn-error ml-auto" onClick={toError}>↓ first error</button>}
        <label className={firstError ? "input input-xs w-40" : "input input-xs ml-auto w-40"}>
          <Search className="size-3 opacity-50" aria-hidden />
          <input type="search" aria-label="Search the Process" placeholder="search" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
      </div>
      <div ref={list} data-process-list onScroll={onScroll} className="max-h-[32rem] overflow-y-auto">
        {attempt.outcome.cached && <Reused nodeId={nodeId} {...attempt.outcome.cached} />}
        {!rows.length && !attempt.outcome.cached && <p className="p-4 text-sm opacity-60">{parts.process}</p>}
        <ul className="divide-y divide-base-300">
          {shown.map((row, i) => <ShownRow key={i} row={row} startedAt={attempt.startedAt} isFirstError={isFirstError} errorRow={errorRow} />)}
        </ul>
        {error
          ? (
            <p role="alert" className="m-2 flex items-center gap-2 text-sm text-error">
              ✕ {error}
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => void onRetry()}>retry</button>
            </p>
          )
          : hasMore && !following && <button type="button" className="btn btn-ghost btn-xs m-2" onClick={() => void onLoadMore()}>load more</button>}
      </div>
      {unseen > 0 && (
        <button type="button" className="btn btn-primary btn-xs absolute bottom-12 left-1/2 -translate-x-1/2 rounded-full shadow" onClick={toBottom}>↓ {unseen} new</button>
      )}
      <footer className="flex flex-wrap gap-4 border-t border-base-300 px-3 py-1.5 font-mono text-xs opacity-70">
        {parts.tokens && stats.tokensIn && <><span>in {stats.tokensIn}</span><span>out {stats.tokensOut}</span><span>cache {stats.cacheRate}</span></>}
        {exitCode !== undefined && <span>exit {exitCode}</span>}
        {(parts.tokens || (attempt.outcome.costUsd ?? 0) > 0) && <span>{stats.spend}</span>}
        <span className="ml-auto">{following ? `${stats.elapsed} so far` : stats.elapsed}</span>
      </footer>
    </div>
  )
}

// A `cache: "tree"` attempt ran nothing: it took the result of the attempt named, which links to that attempt's Process.
function Reused({ nodeId, runId, attempt }: { nodeId: string; runId: string; attempt: number }) {
  return (
    <p data-reused className="p-4 text-sm">
      reused from <a className="link link-hover font-mono" href={nodeLink(runId, nodeId, attempt, "process")}>{runId.slice(0, 8)}/{attempt}</a>
      <span className="opacity-60">: the worktree, command and env were unchanged, so the command didn't run</span>
    </p>
  )
}

type RowProps = { row: Shown; startedAt: string; isFirstError(row: Row | ToolRow): boolean; errorRow: React.RefObject<HTMLLIElement | null> }

function ShownRow({ row, startedAt, isFirstError, errorRow }: RowProps) {
  if (row.kind === "reads") {
    const names = row.rows.map(r => r.call.input)

    return (
      <li className="px-3 py-1.5 text-xs">
        <details>
          <summary className="cursor-pointer opacity-70">{row.rows.length} reads: {names.slice(0, 4).join(", ")}{names.length > 4 ? ", …" : ""}</summary>
          <ul>{row.rows.map((r, i) => <ShownRow key={i} row={r} startedAt={startedAt} isFirstError={isFirstError} errorRow={errorRow} />)}</ul>
        </details>
      </li>
    )
  }
  const first = isFirstError(row)
  const at = row.kind === "tool" ? row.call.at : row.entry.at

  return (
    <li ref={first ? errorRow : undefined} data-first-error={first || undefined} className={first ? "grid grid-cols-[4rem_1.25rem_1fr] gap-1 bg-error/5 px-3 py-1.5 text-sm" : "grid grid-cols-[4rem_1.25rem_1fr] gap-1 px-3 py-1.5 text-sm"}>
      <span className="font-mono text-xs opacity-50">{sinceStart(at, startedAt)}</span>
      <RowBody row={row} />
    </li>
  )
}

function RowBody({ row }: { row: Exclude<Shown, { kind: "reads" }> }) {
  switch (row.kind) {
    case "child":
      return (
        <>
          <span className="opacity-50" aria-hidden>↳</span>
          <div className="flex items-center gap-2 text-xs">
            <span className="font-mono opacity-70">item {row.entry.index + 1} of {row.entry.total}</span>
            <span className={CHILD_BADGE[row.entry.status]}>{row.entry.status}</span>
            <a className="link link-hover font-mono" href={formatRoute({ page: "runs", runId: row.entry.runId })}>Open its Run →</a>
          </div>
        </>
      )
    case "text":
      return <><span className="text-primary" aria-hidden>{"\u2733\uFE0E"}</span><p className="whitespace-pre-wrap">{row.entry.text}</p></>
    case "output":
      return row.entry.stream === "stderr"
        ? <><span className="text-warning" aria-hidden>!</span><pre className="font-mono text-xs whitespace-pre-wrap text-warning">{row.entry.text}</pre></>
        : <><span className="opacity-50" aria-hidden>›</span><pre className="font-mono text-xs whitespace-pre-wrap">{row.entry.text}</pre></>
    case "result":
      return <><span className={row.entry.error ? "text-error" : "text-info"} aria-hidden>{row.entry.error ? "✕" : "\u2692\uFE0E"}</span><Result text={row.entry.text} error={row.entry.error} /></>
    case "tool": {
      const error = row.result?.error === true

      return (
        <>
          <span className={error ? "text-error" : "text-info"} aria-hidden>{error ? "✕" : "\u2692\uFE0E"}</span>
          <div className="min-w-0">
            <div className="flex gap-2">
              <span className="font-mono font-semibold text-info">{row.call.tool}</span>
              <span className="min-w-0 flex-1 truncate font-mono">{row.call.input}</span>
              {row.result?.durationMs !== undefined && <span className="font-mono text-xs opacity-50">{elapsed(row.result.durationMs)}</span>}
            </div>
            {row.result && <Result text={row.result.text} error={error} fold={row.fold} />}
          </div>
        </>
      )
    }
  }
}

function Result({ text, error, fold }: { text: string; error?: boolean; fold?: ToolRow["fold"] }) {
  const [open, setOpen] = useState(false)
  const style = error ? "mt-1 border-l-2 border-error pl-2 font-mono text-xs whitespace-pre-wrap text-error" : "mt-1 border-l-2 border-base-300 pl-2 font-mono text-xs whitespace-pre-wrap opacity-80"
  if (!fold || open) {
    return (
      <div className={style}>
        {text}
        {fold && <button type="button" className="link block text-xs opacity-60" onClick={() => setOpen(false)}>fold</button>}
      </div>
    )
  }

  return (
    <div className={style}>
      {fold.head.join("\n")}
      <button type="button" className="link block text-xs opacity-60" onClick={() => setOpen(true)}>… {fold.hidden} more lines</button>
      {fold.tail.join("\n")}
    </div>
  )
}
