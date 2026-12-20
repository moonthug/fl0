import { useState } from "react"
import type { VersionSummary } from "../lib/api.ts"
import { collapse, type VersionRef, type VersionRow } from "../lib/versions.ts"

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

type Props = { rows: VersionRow[]; before?: VersionRef; after?: VersionRef; onPick(row: VersionRow): void }

// A Flow's versions, newest first; the two being compared are marked A and B.
export function VersionsPanel({ rows, before, after, onPick }: Props) {
  const [open, setOpen] = useState(false)
  const { shown, earlier } = collapse(rows, 5)
  const listed = open ? rows : shown
  const versions = new Set(rows.map(r => r.version)).size
  const earlierVersions = [...new Set(earlier.map(r => r.version))]

  return (
    <aside aria-label="Versions" className="flex w-[27rem] shrink-0 flex-col overflow-y-auto border-r border-base-300 bg-base-200">
      <div className="flex items-center gap-2 px-4 py-3">
        <h2 className="font-bold">Versions</h2>
        <span className="badge badge-sm badge-neutral">{versions}</span>
      </div>
      <ul className="flex flex-col">
        {listed.map(row => {
          const mark = same(row, before) ? "A" : same(row, after) ? "B" : undefined
          return (
            <li key={`${row.version}:${row.hash}`} data-version={row.label} className={mark ? "border-l-2 border-primary bg-base-300/60" : "border-l-2 border-transparent"}>
              <button type="button" className="flex w-full items-start gap-3 px-4 py-2 text-left hover:bg-base-300/40" onClick={() => onPick(row)} disabled={!row.comparable} aria-pressed={Boolean(mark)}>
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
                    {row.parentVersion !== null && <span>· from v{row.parentVersion}</span>}
                    {row.equals !== undefined && <span className="badge badge-sm badge-ghost" title={`The same graph as v${row.equals}`}>≡ v{row.equals}</span>}
                    {row.hash === null && <span className="badge badge-sm badge-soft badge-error" title="This graph no longer reads as a Flow">unreadable</span>}
                    {row.twoGraphs && <span className="badge badge-sm badge-soft badge-warning" title="Two graphs were seen under this version">⚠ 2 graphs</span>}
                  </span>
                </span>
                <span className="shrink-0 text-xs opacity-60">{runs(row.runs)}</span>
              </button>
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
      </ul>
    </aside>
  )
}
