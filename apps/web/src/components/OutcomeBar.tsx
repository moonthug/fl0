import type { ScorecardRow } from "../lib/api.ts"

// A row's finished Runs by how they ended: green succeeded, red failed or stuck, grey stopped.
export function OutcomeBar({ row, className = "h-1.5 w-24" }: { row: ScorecardRow; className?: string }) {
  const { succeeded, failed, stuck, stopped } = row.statuses
  const parts = [
    { runs: succeeded, cls: "bg-success" },
    { runs: failed + stuck, cls: "bg-error" },
    { runs: stopped, cls: "bg-base-content/30" },
  ]
  // Stuck shares failed's red, but is counted apart, as fl0 scorecard counts it.
  const label = `${succeeded} succeeded, ${failed} failed, ${stuck} stuck, ${stopped} stopped`

  return (
    <span data-outcome-bar role="img" aria-label={label} title={label} className={`flex shrink-0 gap-px overflow-hidden rounded-full ${className}`}>
      {parts.map(p => p.runs > 0 && <span key={p.cls} className={p.cls} style={{ flexGrow: p.runs }} />)}
    </span>
  )
}
