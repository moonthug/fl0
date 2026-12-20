import { Info } from "lucide-react"
import type { ScorecardRow } from "../lib/api.ts"
import { EVIDENCE, LAST, endingGlyph, share, usd } from "../lib/scorecard.ts"
import { OutcomeBar } from "./OutcomeBar.tsx"

export type StripRow = { label: string; row?: ScorecardRow }

// The two compared versions' Runs, one line each, read from the scorecard.
export function OutcomesStrip({ rows, smallSample }: { rows: StripRow[]; smallSample: number }) {
  return (
    <section aria-label="Outcomes" className="rounded-box border border-base-300 bg-base-200 px-4 py-3">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-bold">
        How their Runs ended
        <span className="text-xs font-normal opacity-60">last {LAST} finished Runs · from the scorecard</span>
        <span className="tooltip tooltip-left ml-auto font-normal" data-tip={EVIDENCE} title={EVIDENCE}><Info size={12} aria-hidden className="opacity-60" /></span>
      </h3>
      <ul className="flex flex-col gap-1.5">
        {rows.map(({ label, row }) => {
          const top = row?.endings[0]
          return (
            <li key={label} data-outcome className="grid grid-cols-[6rem_9rem_3.5rem_4rem_8rem_1fr] items-center gap-3 text-sm">
              <span className="badge badge-sm badge-soft badge-primary font-mono">{label}</span>
              {row ? (
                <>
                  <OutcomeBar row={row} className="h-2 w-36" />
                  <span className="font-mono font-semibold">{share(row.statuses.succeeded, row.runs, smallSample)}</span>
                  <span className="font-mono">{usd(row.costUsd.median)}</span>
                  <span>{row.prs.runs ? `🟢 ${row.prs.merged}/${row.prs.runs} merged` : "no PRs"}</span>
                  <span className="truncate">{top ? `${endingGlyph(top)} ${top.nodeId} ×${top.runs}` : ""}</span>
                </>
              ) : <span className="col-span-5 opacity-60">no finished Runs</span>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
