import { Info } from "lucide-react"
import type { ScorecardRow } from "../lib/api.ts"
import { EVIDENCE, LAST, endingGlyph, share, usd } from "../lib/scorecard.ts"
import { NodeName, type NodeOf } from "./NodeName.tsx"
import { OutcomeBar } from "./OutcomeBar.tsx"

export type StripRow = { label: string; row?: ScorecardRow }

// The two compared versions' Runs, one line each, read from the scorecard.
type Props = {
  rows: StripRow[]
  smallSample: number
  // The Flow's Nodes, so an ending reads as the canvas names the Node.
  nodeOf?: NodeOf
  // Column headings and a colour key, for the Versions tab; the compare view leaves them out.
  headed?: boolean
}

const COLUMNS = "grid grid-cols-[6rem_9rem_3.5rem_4rem_10rem_1fr] items-center gap-3"
const HEADS = ["version", "status", "✓", "median $", "PRs merged", "ended at (not ✓)"]

export function OutcomesStrip({ rows, smallSample, nodeOf, headed = false }: Props) {
  return (
    <section aria-label="Outcomes" className="rounded-box border border-base-300 bg-base-200 px-4 py-3">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-bold">
        How their Runs ended
        <span className="text-xs font-normal opacity-60">last {LAST} finished Runs · from the scorecard</span>
        {headed && (
          <span data-legend className="ml-auto flex items-center gap-3 text-xs font-normal opacity-70">
            <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-success" />succeeded</span>
            <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-error" />failed</span>
            <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-base-content/30" />stopped</span>
          </span>
        )}
        <span className={headed ? "tooltip tooltip-left font-normal" : "tooltip tooltip-left ml-auto font-normal"} data-tip={EVIDENCE} title={EVIDENCE}><Info size={12} aria-hidden className="opacity-60" /></span>
      </h3>
      {headed && <div className={`${COLUMNS} mb-1 text-xs opacity-60`}>{HEADS.map(h => <span key={h} role="columnheader">{h}</span>)}</div>}
      <ul className="flex flex-col gap-1.5">
        {rows.map(({ label, row }) => {
          const top = row?.endings[0]
          return (
            <li key={label} data-outcome className={`${COLUMNS} text-sm`}>
              <span className="badge badge-sm badge-soft badge-primary font-mono">{label}</span>
              {row ? (
                <>
                  <OutcomeBar row={row} className="h-2 w-36" />
                  <span className="font-mono font-semibold">{share(row.statuses.succeeded, row.runs, smallSample)}</span>
                  <span className="font-mono">{usd(row.costUsd.median)}</span>
                  <span>{row.prs.runs ? `🟢 ${row.prs.merged}/${row.prs.runs} merged` : "no PRs"}
                    {/* A PR that couldn't be read is neither merged nor not, so it is said apart, as fl0 scorecard does. */}
                    {row.prs.unknown > 0 && <span className="ml-1 text-xs opacity-60" title="PRs whose state couldn't be read">({row.prs.unknown} unread)</span>}</span>
                  <span className="truncate">{top && <>{endingGlyph(top)} <NodeName {...(nodeOf?.(top.nodeId) ?? { label: top.nodeId })} /> ×{top.runs}</>}</span>
                </>
              ) : <span className="col-span-5 opacity-60">no finished Runs</span>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
