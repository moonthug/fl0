import { useMemo } from "react"
import type { DayStats } from "../lib/api.ts"
import { COST, SUCCEEDED, trendOptions, UNSUCCESSFUL } from "../lib/flowCharts.ts"
import { describeMarker, markersOf, type VersionStats } from "../lib/flowStats.ts"
import { Chart } from "./Chart.tsx"

const HEIGHT = 250

type Props = { daily: DayStats[]; versions: VersionStats[] }

// Runs a day by how they ended and what one cost, with a line where each version went live.
export function FlowTrendChart({ daily, versions }: Props) {
  const options = useMemo(() => trendOptions(daily, versions, HEIGHT), [daily, versions])

  return (
    <figure className="mb-4">
      <figcaption className="flex flex-wrap items-center gap-x-3 text-xs text-base-content/60">
        <h3 className="mr-auto text-[13px] font-semibold">Runs a day</h3>
        <span className="flex items-center gap-1.5"><span className="size-2 rounded-xs" style={{ background: SUCCEEDED }} aria-hidden />succeeded</span>
        <span className="flex items-center gap-1.5"><span className="size-2 rounded-xs" style={{ background: UNSUCCESSFUL }} aria-hidden />didn't</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 rounded-full" style={{ background: COST }} aria-hidden />average cost, right</span>
      </figcaption>
      <Chart options={options} height={HEIGHT} label="Runs a day by how they ended, with their average cost" interactive />
      <ul className="sr-only">{markersOf(daily, versions).map(m => <li key={m.version.version}>{describeMarker(m)}</li>)}</ul>
    </figure>
  )
}
