import { useMemo } from "react"
import { formatDuration } from "../lib/duration.ts"
import { historyOptions, type HistoryKind } from "../lib/flowCharts.ts"
import { formatRoute } from "../lib/route.ts"
import { formatCost, OUTCOME_COLOR, OUTCOMES, type RunPoint } from "../lib/runHistory.ts"
import { Chart } from "./Chart.tsx"

const HEIGHT = 88

const day = (at: string) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" })

const open = (runId: string) => { window.location.hash = formatRoute({ page: "runs", runId }) }

// A Flow's finished Runs, oldest to newest: what each cost and how long it took, coloured by how it ended.
export function RunHistoryChart({ points }: { points: RunPoint[] }) {
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label="Outcomes" className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {OUTCOMES.map(outcome => (
          <li key={outcome} className="flex items-center gap-1">
            <span className="size-2 rounded-full" style={{ background: OUTCOME_COLOR[outcome] }} aria-hidden />
            {outcome}
          </li>
        ))}
      </ul>

      <Series kind="cost" name="Cost" points={points} most={formatCost(Math.max(...points.map(p => p.costUsd)))} />
      <Series kind="duration" name="Duration" points={points} most={formatDuration(Math.max(...points.map(p => p.durationMs)))} />

      <div className="flex justify-between text-xs opacity-60">
        <span>{day(points[0]!.startedAt)}</span>
        <span>{points.length === 1 ? "1 run" : `${points.length} runs`}</span>
        <span>{day(points.at(-1)!.startedAt)}</span>
      </div>
      <p className="text-xs opacity-60">Each point is a finished Run, oldest first. Click one to open it.</p>
    </div>
  )
}

function Series({ kind, name, points, most }: { kind: HistoryKind; name: string; points: RunPoint[]; most: string }) {
  const options = useMemo(() => historyOptions(kind, points, HEIGHT, open), [kind, points])

  return (
    <figure>
      <figcaption className="flex justify-between text-xs">
        <span className="font-semibold opacity-70">{name}</span>
        <span className="opacity-60">up to {most}</span>
      </figcaption>
      <Chart options={options} height={HEIGHT} label={`${name} per run`} interactive />
    </figure>
  )
}
