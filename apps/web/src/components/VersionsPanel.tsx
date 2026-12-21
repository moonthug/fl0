import { GitFork, RotateCcw } from "lucide-react"
import { useState } from "react"
import type { ScorecardRow, VersionSummary } from "../lib/api.ts"
import { EVIDENCE, LAST, usd } from "../lib/scorecard.ts"
import { collapse, type VersionRef, type VersionRow } from "../lib/versions.ts"
import { OutcomeBar } from "./OutcomeBar.tsx"

// Full class strings per source, so Tailwind sees them whole.
const SOURCE: Record<NonNullable<VersionSummary["source"]>, string> = {
  canvas: "badge badge-sm badge-outline badge-info",
  file: "badge badge-sm badge-outline",
  git: "badge badge-sm badge-outline badge-warning",
  restore: "badge badge-sm badge-outline badge-success",
  run: "badge badge-sm badge-outline badge-primary",
}

// "2h", "3d": how long ago, short enough for a row.
export function ago(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000))
  if (minutes < 60) return `${minutes}m`
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`

  return `${Math.round(minutes / 60 / 24)}d`
}

const runs = (n: number) => (n === 0 ? "no Runs" : n === 1 ? "1 Run" : `${n} Runs`)

const same = (row: VersionRow, ref?: VersionRef) => ref?.version === row.version && ref.hash === row.hash

// What a person can do with an old version: open it as the canvas draft, or save it as a new Flow.
export type VersionActions = { openAsDraft(ref: VersionRef): void; saveAsNew(ref: VersionRef): void }

type Props = {
  rows: VersionRow[]
  before?: VersionRef
  after?: VersionRef
  onPick(row: VersionRow): void
  // A version's finished Runs from the scorecard; left out, rows show only their Run count.
  outcome?: (row: VersionRow) => ScorecardRow | undefined
  merged?: boolean
  onMerged?(merged: boolean): void
  actions?: VersionActions
  // Given when the server holds older versions than rows; reads the next page of them.
  onMore?(): void
  loadingMore?: boolean
}

// A Flow's versions, newest first; the two being compared are marked A and B.
export function VersionsPanel({ rows, before, after, onPick, outcome, merged = false, onMerged, actions, onMore, loadingMore = false }: Props) {
  const [open, setOpen] = useState(false)
  const { shown, earlier } = collapse(rows, 5)
  const listed = open ? rows : shown
  const versions = new Set(rows.map(r => r.version)).size
  const earlierVersions = [...new Set(earlier.map(r => r.version))]

  return (
    <aside aria-label="Versions" className="flex w-[27rem] shrink-0 flex-col overflow-y-auto border-r border-base-300 bg-base-200">
      <div className="flex items-center gap-2 px-4 py-3">
        <h2 className="font-bold">Versions</h2>
        <span className="badge badge-sm badge-neutral">{versions}{onMore ? "+" : ""}</span>
        {outcome && <span className="ml-auto text-xs opacity-60">last {LAST} finished Runs</span>}
        {onMerged && (
          <label className="label gap-2 text-xs" title="Count the Runs of versions with the same graph (≡) together">
            <input type="checkbox" className="toggle toggle-xs" aria-label="Merge identical versions" checked={merged} onChange={e => onMerged(e.target.checked)} />
            ≡ merged
          </label>
        )}
      </div>
      <ul className="flex flex-col">
        {listed.map(row => {
          const mark = same(row, before) ? "A" : same(row, after) ? "B" : undefined
          return (
            <li key={`${row.version}:${row.hash}`} data-version={row.label} className={mark ? "group flex border-l-2 border-primary bg-base-300/60" : "group flex border-l-2 border-transparent"}>
              <button type="button" className="flex min-w-0 flex-1 items-start gap-3 py-2 pl-4 pr-2 text-left hover:bg-base-300/40" onClick={() => onPick(row)} disabled={!row.comparable} aria-pressed={Boolean(mark)}>
                <span className={mark ? "mt-0.5 grid size-4 shrink-0 place-items-center rounded-sm bg-primary text-[10px] font-bold text-primary-content" : "mt-0.5 size-4 shrink-0 rounded-sm border border-base-content/30"}>{mark ?? ""}</span>
                <span className="w-16 shrink-0 font-mono text-sm font-semibold">
                  v{row.version}
                  {row.twoGraphs && row.hash && <span className="block text-[10px] font-normal opacity-60">·{row.hash.slice(0, 6)}</span>}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate text-sm">{row.note ?? "—"}</span>
                  <span className="flex flex-wrap items-center gap-1 text-xs opacity-80">
                    {row.source && <span className={SOURCE[row.source]}>{row.source}</span>}
                    {row.by && <span>{row.by} ·</span>}
                    <span title={row.savedAt}>{ago(row.savedAt)}</span>
                    {row.parentVersion !== null && <span>· from {row.parentId ? `${row.parentId} ` : ""}v{row.parentVersion}</span>}
                    {row.equals !== undefined && <span className="badge badge-sm badge-ghost" title={`The same graph as v${row.equals}`}>≡ v{row.equals}</span>}
                    {row.hash === null && <span className="badge badge-sm badge-soft badge-error" title="This graph no longer reads as a Flow">unreadable</span>}
                    {row.twoGraphs && <span className="badge badge-sm badge-soft badge-warning" title="Two graphs were seen under this version">⚠ 2 graphs</span>}
                  </span>
                </span>
                <Outcome row={outcome?.(row)} runs={row.runs} />
              </button>
              {actions && row.hash !== null && (
                <span className="flex shrink-0 flex-col justify-center gap-1 pr-2">
                  <button type="button" className="btn btn-ghost btn-xs" title={`Open v${row.version} as the canvas draft`} aria-label={`Open ${row.label} as draft`} onClick={() => actions.openAsDraft({ version: row.version, hash: row.hash })}><RotateCcw size={12} aria-hidden /></button>
                  <button type="button" className="btn btn-ghost btn-xs" title={`Save v${row.version} as a new Flow`} aria-label={`Save ${row.label} as a new Flow`} onClick={() => actions.saveAsNew({ version: row.version, hash: row.hash })}><GitFork size={12} aria-hidden /></button>
                </span>
              )}
            </li>
          )
        })}
        {earlier.length > 0 && !open && (
          <li className="flex items-center gap-3 px-4 py-2 text-sm opacity-80">
            <span className="w-20 font-mono">v{earlierVersions.at(-1)}–{earlierVersions[0]}</span>
            <span className="flex-1">{earlierVersions.length} earlier versions</span>
            <button type="button" className="btn btn-xs" onClick={() => setOpen(true)}>show</button>
          </li>
        )}
        {onMore && (open || !earlier.length) && (
          <li className="p-2">
            <button type="button" className="btn btn-ghost btn-sm btn-block" disabled={loadingMore} onClick={onMore}>
              {loadingMore ? <span className="loading loading-spinner loading-xs" aria-label="Loading older versions" /> : "Load older versions"}
            </button>
          </li>
        )}
      </ul>
      {outcome && (
        <div className="mt-auto flex items-center gap-3 border-t border-base-300 px-4 py-2 text-xs opacity-70">
          <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-success" />succeeded</span>
          <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-error" />failed</span>
          <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-base-content/30" />stopped</span>
          <span className="ml-auto" title={EVIDENCE}>ⓘ evidence, not proof</span>
        </div>
      )}
    </aside>
  )
}

// A version's last Runs as a bar, with what a Run cost at the median.
function Outcome({ row, runs: count }: { row?: ScorecardRow; runs: number }) {
  if (!row) return <span className="shrink-0 text-xs opacity-60">{runs(count)}</span>

  return (
    <span className="flex shrink-0 flex-col items-end gap-1">
      <OutcomeBar row={row} className="h-1.5 w-20" />
      <span className="font-mono text-xs opacity-80" title="median cost of a finished Run">{usd(row.costUsd.median)} · {runs(count)}</span>
    </span>
  )
}
