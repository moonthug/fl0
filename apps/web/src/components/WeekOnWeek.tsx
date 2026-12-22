import type { WeekStats } from "../lib/api.ts"
import { dollars, percent, shortTime, trendOf } from "../lib/flowStats.ts"

const ROWS = [
  { name: "success", label: "succeeded", value: (w: WeekStats) => w.successRate, format: percent, betterWhen: "higher" },
  { name: "cost", label: "a Run", value: (w: WeekStats) => w.costPerRunUsd, format: dollars, betterWhen: "lower" },
  { name: "time", label: "median time", value: (w: WeekStats) => w.medianSec, format: shortTime, betterWhen: "lower" },
] as const

// The last 7 days against the 7 before: an arrow for which way each went, green when that's better.
export function WeekOnWeek({ last, prior }: { last: WeekStats; prior: WeekStats }) {
  return (
    <section aria-label="Week on week" className="mb-4">
      <h3 className="mb-2 text-[17px] font-bold">Last 7 days <span className="text-[13px] font-normal text-base-content/60">against the 7 before</span></h3>
      <dl className="grid grid-cols-3 gap-2">
        {ROWS.map(row => {
          const trend = trendOf(row.value(last), row.value(prior), row.betterWhen)

          return (
            <div key={row.name} data-week={row.name} className="flex flex-col-reverse justify-end rounded-box border border-base-300 bg-base-100 px-3 py-2">
              <dt className="text-[13px] text-base-content/60">{row.label} · was {row.format(row.value(prior))}</dt>
              <dd className="text-[17px] leading-tight font-bold tabular-nums">
                {row.format(row.value(last))}
                {trend && (
                  <span aria-label={`${trend.better ? "better" : "worse"} than the 7 days before`} className={trend.better ? "ml-1.5 text-sm text-success" : "ml-1.5 text-sm text-error"}>
                    {trend.up ? "▲" : "▼"}
                  </span>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
