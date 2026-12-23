import { useState } from "react"
import { formatRoute } from "../lib/route.ts"
import { formatCost, OUTCOME_CLASS, outcomeClass, OUTCOMES, rise, spread, type RunPoint } from "../lib/runHistory.ts"
import { shortId } from "../lib/runList.ts"
import { formatDuration } from "../lib/duration.ts"

// The SVG's own units; it scales to the inspector's width.
const WIDTH = 320
const HEIGHT = 80
const PAD = 10
const BASELINE = HEIGHT - PAD

const day = (at: string) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" })

// The words a point is known by: its link's name, and in parts its tooltip.
const describe = (p: RunPoint) => [`Run ${shortId(p.id)}`, p.subject, formatCost(p.costUsd), formatDuration(p.durationMs), p.status].filter(Boolean).join(", ")

// A Flow's finished Runs, oldest to newest: what each cost and how long it took, coloured by how it ended.
export function RunHistoryChart({ points }: { points: RunPoint[] }) {
  const [active, setActive] = useState<string>()
  const xs = spread(points.length, PAD, WIDTH - PAD)
  const shown = points.findIndex(p => p.id === active)
  const point = points[shown]
  // As a share of the width, so the tooltip follows its point and still stays inside the inspector at either end.
  const along = point ? (xs[shown]! / WIDTH) * 100 : 0

  const series = (label: string, name: string, value: (p: RunPoint) => number, format: (n: number) => string) => {
    const max = Math.max(0, ...points.map(value))
    const ys = points.map(p => rise(value(p), max, BASELINE, PAD))

    return (
      <figure>
        <figcaption className="flex justify-between text-xs">
          <span className="font-semibold opacity-70">{name}</span>
          <span className="opacity-60">up to {format(max)}</span>
        </figcaption>
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="w-full" role="group" aria-label={label}>
          <line x1={0} x2={WIDTH} y1={BASELINE} y2={BASELINE} className="stroke-base-content/20" />
          {point && <line x1={xs[shown]} x2={xs[shown]} y1={0} y2={HEIGHT} className="stroke-base-content/30" />}
          <polyline points={points.map((_, i) => `${xs[i]},${ys[i]}`).join(" ")} className="fill-none stroke-base-content/20" />
          {points.map((p, i) => (
            <a
              key={p.id}
              href={formatRoute({ page: "runs", runId: p.id })}
              aria-label={describe(p)}
              data-active={p.id === active ? "" : undefined}
              className="outline-none"
              onMouseEnter={() => setActive(p.id)}
              onMouseLeave={() => setActive(undefined)}
              onFocus={() => setActive(p.id)}
              onBlur={() => setActive(undefined)}
            >
              <circle cx={xs[i]} cy={ys[i]} r={p.id === active ? 5.5 : 4} className={`${outcomeClass(p.status)} ${p.id === active ? "stroke-base-content" : "stroke-base-200"}`} />
              {/* A wider target than the dot, so a point is easy to hover and click. */}
              <circle cx={xs[i]} cy={ys[i]} r={9} className="fill-transparent" />
            </a>
          ))}
        </svg>
      </figure>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <ul aria-label="Outcomes" className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {OUTCOMES.map(outcome => (
          <li key={outcome} className="flex items-center gap-1">
            <svg viewBox="0 0 8 8" className="size-2" aria-hidden="true"><circle cx={4} cy={4} r={4} className={OUTCOME_CLASS[outcome]} /></svg>
            {outcome}
          </li>
        ))}
      </ul>

      <div className="relative flex flex-col gap-3">
        {series("Cost per run", "Cost", p => p.costUsd, formatCost)}
        {series("Duration per run", "Duration", p => p.durationMs, formatDuration)}
        <div className="flex justify-between text-xs opacity-60">
          <span>{day(points[0]!.startedAt)}</span>
          <span>{points.length === 1 ? "1 run" : `${points.length} runs`}</span>
          <span>{day(points.at(-1)!.startedAt)}</span>
        </div>

        {point && (
          <div
            role="tooltip"
            className="pointer-events-none absolute top-full z-10 mt-1 w-max max-w-64 rounded-box border border-base-300 bg-base-100 p-2 text-xs shadow"
            style={{ left: `${along}%`, transform: `translateX(-${along}%)` }}
          >
            <div className="font-semibold">Run <code>{shortId(point.id)}</code></div>
            {point.subject && <div className="truncate">{point.subject}</div>}
            <div>{formatCost(point.costUsd)} · {formatDuration(point.durationMs)}</div>
            <div className="flex items-center gap-1">
              <svg viewBox="0 0 8 8" className="size-2" aria-hidden="true"><circle cx={4} cy={4} r={4} className={outcomeClass(point.status)} /></svg>
              {point.status}
            </div>
          </div>
        )}
      </div>
      <p className="text-xs opacity-60">Each point is a finished Run, oldest first. Click one to open it.</p>
    </div>
  )
}
