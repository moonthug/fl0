import { useEffect, useRef, useState } from "react"
import type { DayStats } from "../lib/api.ts"
import { delta, dollars, markersOf, percent, shortTime, type Marker, type VersionStats } from "../lib/flowStats.ts"

const HEIGHT = 190
// Margins hold the labels, so none sits over a bar: success on the left, cost on the right, days and version dots below.
const LEFT = 40
const RIGHT = 48
const TOP = 10
const BOTTOM = 40
// Until it has been measured, and in tests, where nothing is laid out.
const FALLBACK_WIDTH = 560

const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })

// What changed from the version before, in the words the versions table uses.
export function describeMarker({ version, before }: Marker): string {
  const went = `v${version.version} went live ${dayLabel(version.liveAt.slice(0, 10))}`
  if (!before) return went
  const changes = [
    ["success", delta(version.successRate, before.successRate, false)],
    ["cost", delta(version.avgCostUsd, before.avgCostUsd, true)],
    ["median", delta(version.medianSec, before.medianSec, true)],
  ] as const
  const said = changes.flatMap(([name, d]) => (d ? [`${name} ${d.up ? "▲" : "▼"}${d.text}`] : []))

  return `${went}; against v${before.version}: ${said.length ? said.join(", ") : "about the same"}`
}

// The chart draws at its real width, so text and dots keep their size whatever the panel's.
function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(FALLBACK_WIDTH)

  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => { if (entry?.contentRect.width) setWidth(Math.round(entry.contentRect.width)) })
    observer.observe(el)

    return () => observer.disconnect()
  }, [])

  return [ref, width] as const
}

// A line through the days that have a value, broken over those without.
function pathOf(values: (number | null)[], x: (i: number) => number, y: (v: number) => number): string {
  let pen = "M"

  return values.map((v, i) => {
    if (v === null) { pen = "M"; return "" }
    const step = `${pen}${x(i).toFixed(1)},${y(v).toFixed(1)}`
    pen = "L"

    return step
  }).join(" ").trim()
}

// The days with a figure but none either side, which a path alone wouldn't draw.
const loneOf = (values: (number | null)[]) => values.flatMap((v, i) => (v !== null && values[i - 1] == null && values[i + 1] == null ? [i] : []))

// Gap between dots of versions live on the same day.
const MARKER_GAP = 12

// Runs per day as bars, average cost and success rate as lines over them, and a dot under the day each version went live.
export function FlowTrendChart({ daily, versions }: { daily: DayStats[]; versions: VersionStats[] }) {
  const [ref, width] = useWidth()
  const [active, setActive] = useState<number>()
  const plotW = Math.max(1, width - LEFT - RIGHT)
  const plotBottom = HEIGHT - BOTTOM
  const plotH = plotBottom - TOP
  const slot = plotW / Math.max(1, daily.length)
  const barW = Math.max(1, Math.min(28, slot * 0.7))
  const mid = (i: number) => LEFT + slot * (i + 0.5)

  const maxRuns = Math.max(1, ...daily.map(d => d.runs))
  const maxCost = Math.max(0, ...daily.map(d => d.avgCostUsd ?? 0)) || 1
  const costY = (usd: number) => plotBottom - (usd / maxCost) * plotH
  const rateY = (rate: number) => plotBottom - rate * plotH
  const markers = markersOf(daily, versions)
  // Versions live on the same day sit side by side, centred on it, so each can be hovered.
  const markerX = markers.map((m, i) => {
    const sameDay = markers.filter(o => o.index === m.index)
    const nth = markers.slice(0, i).filter(o => o.index === m.index).length

    return mid(m.index) + (nth - (sameDay.length - 1) / 2) * MARKER_GAP
  })
  const shown = active === undefined ? undefined : markers[active]
  // Every few days, so the dates never run into each other.
  const every = Math.max(1, Math.ceil(daily.length / Math.max(1, Math.floor(plotW / 56))))

  return (
    <figure className="mb-4">
      <figcaption className="mb-1.5 flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] text-base-content/60">
        <span className="flex items-center gap-1.5"><span className="size-[9px] rounded-xs bg-primary/40" aria-hidden />Runs a day, up to {maxRuns}</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 bg-success" aria-hidden />success, left</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 bg-warning" aria-hidden />avg cost, right</span>
        <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-base-content" aria-hidden />version went live</span>
      </figcaption>
      <div ref={ref} className="relative w-full">
        <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} className="block max-w-full" role="img" aria-label="Runs, cost and success by day">
          {[0, 0.5, 1].map(rate => (
            <g key={rate}>
              <line x1={LEFT} x2={width - RIGHT} y1={rateY(rate)} y2={rateY(rate)} className="stroke-base-content/10" />
              <text x={LEFT - 6} y={rateY(rate)} dy="0.32em" textAnchor="end" className="fill-success text-[11px]">{percent(rate)}</text>
              <text x={width - RIGHT + 6} y={rateY(rate)} dy="0.32em" className="fill-warning text-[11px]">{dollars(maxCost * rate)}</text>
            </g>
          ))}
          {daily.map((d, i) => {
            const h = (d.runs / maxRuns) * plotH

            return <rect key={d.day} data-bar x={mid(i) - barW / 2} y={plotBottom - h} width={barW} height={h} rx={2} className="fill-primary/40"><title>{`${dayLabel(d.day)}: ${d.runs} ${d.runs === 1 ? "Run" : "Runs"}, ${percent(d.successRate)} succeeded, ${dollars(d.avgCostUsd)} a Run`}</title></rect>
          })}
          <path data-line="success" d={pathOf(daily.map(d => d.successRate), mid, rateY)} className="fill-none stroke-success" strokeWidth={2} strokeLinejoin="round" />
          <path data-line="cost" d={pathOf(daily.map(d => d.avgCostUsd), mid, costY)} className="fill-none stroke-warning" strokeWidth={2} strokeLinejoin="round" />
          {loneOf(daily.map(d => d.successRate)).map(i => <circle key={`s${i}`} data-point="success" cx={mid(i)} cy={rateY(daily[i]!.successRate!)} r={2.5} className="fill-success" />)}
          {loneOf(daily.map(d => d.avgCostUsd)).map(i => <circle key={`c${i}`} data-point="cost" cx={mid(i)} cy={costY(daily[i]!.avgCostUsd!)} r={2.5} className="fill-warning" />)}
          <line x1={LEFT} x2={width - RIGHT} y1={plotBottom} y2={plotBottom} className="stroke-base-content/30" />
          {daily.map((d, i) => ((daily.length - 1 - i) % every === 0
            ? <text key={d.day} x={mid(i)} y={HEIGHT - 6} textAnchor="middle" className="fill-base-content/60 text-[11px]">{dayLabel(d.day)}</text>
            : null))}
          {markers.map((m, i) => (
            <circle
              key={m.version.version}
              data-marker={`v${m.version.version}`}
              cx={markerX[i]}
              cy={plotBottom + 9}
              r={5}
              tabIndex={0}
              className="cursor-default fill-base-content stroke-base-100 outline-none focus:stroke-primary"
              strokeWidth={2}
              aria-label={describeMarker(m)}
              onMouseOver={() => setActive(i)}
              onMouseOut={() => setActive(undefined)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(undefined)}
            >
              <title>{describeMarker(m)}</title>
            </circle>
          ))}
        </svg>
        {shown && (
          <div
            role="tooltip"
            className="pointer-events-none absolute z-10 w-max max-w-[260px] -translate-x-1/2 rounded-box border border-base-300 bg-base-100 px-2.5 py-1.5 text-xs shadow"
            style={{ left: Math.min(width - 130, Math.max(130, markerX[active!]!)), bottom: BOTTOM - 2 }}
          >
            <b>v{shown.version.version}</b> {describeMarker(shown).replace(/^v\d+ /, "")}
            <div className="text-base-content/60">{percent(shown.version.successRate)} succeeded · {dollars(shown.version.avgCostUsd)} a Run · {shortTime(shown.version.medianSec)} median</div>
          </div>
        )}
      </div>
    </figure>
  )
}
