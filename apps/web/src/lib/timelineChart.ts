import type { ApexOptions } from "apexcharts"
import { tip } from "./chartTip.ts"
import { formatDuration } from "./duration.ts"
import { formatCost } from "./runHistory.ts"
import { SEGMENT_NAME, type Bar, type Segment, type SegmentKind, type Timeline } from "./timeline.ts"

// One row of the chart: the Run's own, or a Node visit's, whose bars open their attempt when it is this Run's.
export type Lane = { key: string; name: string; bars: Bar[]; run?: true; clickable?: boolean }

// Rows as tall as the names beside them (design A: 34px for the Run, 28px for each visit).
export const RUN_ROW = 34
export const ROW = 28

const MUTED = "color-mix(in oklab, var(--color-base-content) 60%, transparent)"
const GREY = "#8a8a96"

// Segment colours keep the canvas's state vocabulary; queued and backoff are grey, told apart by their texture.
export const SEGMENT_COLOR: Record<SegmentKind, string> = { queued: GREY, running: "var(--state-run)", waiting: "var(--state-wait)", backoff: GREY }

type Series = "lane" | "run" | "paused" | SegmentKind | "failed" | "stopped"
const SERIES: { id: Series; color: string; fill: "solid" | "pattern"; style?: string }[] = [
  { id: "lane", color: "transparent", fill: "solid" },
  { id: "run", color: "var(--color-base-300)", fill: "solid" },
  { id: "paused", color: "#7a7a85", fill: "pattern", style: "verticalLines" },
  { id: "queued", color: SEGMENT_COLOR.queued, fill: "pattern", style: "circles" },
  { id: "running", color: SEGMENT_COLOR.running, fill: "solid" },
  { id: "waiting", color: SEGMENT_COLOR.waiting, fill: "solid" },
  { id: "backoff", color: SEGMENT_COLOR.backoff, fill: "pattern", style: "slantedLines" },
  { id: "failed", color: "var(--state-fail)", fill: "solid" },
  { id: "stopped", color: GREY, fill: "solid" },
]

// What a point of the chart stands for, so its tip and click can find it.
export type Point = { lane: Lane; bar?: Bar; segment?: Segment }

const MARKER_ICON = { limit: "⏲", stop: "■", retry: "↻" } as const

// The text of a bar's tip: its attempt, how long each part took, and what it cost.
export function barTip(lane: Lane, bar: Bar): { title: string; figures: { name: string; value: string }[] } {
  const figures = [{ name: "duration", value: formatDuration(bar.to - bar.from) }]
  for (const s of bar.segments) figures.push({ name: SEGMENT_NAME[s.kind], value: formatDuration(s.to - s.from) })
  figures.push({ name: "cost", value: bar.costUsd === undefined ? "—" : formatCost(bar.costUsd) })

  return { title: `${lane.name} · ${bar.started ? `attempt ${bar.attempt}` : "never started"}${bar.failed ? " · failed" : bar.stopped ? " · stopped" : bar.open ? " · going" : ""}`, figures }
}

// Each Node attempt as a bar on the Run's time axis, split into coloured segments, with markers for one-off events.
export function timelineOptions(lanes: Lane[], tl: Timeline, onOpen?: (nodeId: string, attempt: number) => void): ApexOptions {
  const span = Math.max(tl.to - tl.from, 1000)
  // End stripes and stop squares are a sliver of the axis, so they show at any zoom.
  const sliver = span / 160
  const points: Point[][] = SERIES.map(() => [])
  const data: { x: string; y: [number, number] }[][] = SERIES.map(() => [])
  const put = (series: Series, lane: Lane, y: [number, number], point: Omit<Point, "lane"> = {}) => {
    const i = SERIES.findIndex(s => s.id === series)
    data[i]!.push({ x: lane.key, y })
    points[i]!.push({ lane, ...point })
  }

  for (const lane of lanes) {
    // A zero-length point per row first, so rows keep their order whichever series draws on them.
    put("lane", lane, [tl.from, tl.from])
    if (lane.run) {
      let at = tl.from
      for (const gap of tl.stopped) {
        put("run", lane, [at, gap.from])
        put("paused", lane, [gap.from, gap.to])
        at = gap.to
      }
      put("run", lane, [at, tl.to])
      continue
    }
    for (const bar of lane.bars) {
      for (const segment of bar.segments) put(segment.kind, lane, [segment.from, segment.to], { bar, segment })
      // An attempt over within the same instant, such as an End's, still gets a sliver to point at.
      if (!bar.segments.length) put("running", lane, [bar.from, bar.from + sliver], { bar })
      if (bar.failed) put("failed", lane, [Math.max(bar.from, bar.to - sliver), bar.to], { bar })
      if (bar.stopped) put("stopped", lane, [bar.to + sliver / 2, bar.to + sliver * 1.5], { bar })
    }
  }

  const height = lanes.reduce((h, l) => h + (l.run ? RUN_ROW : ROW), 0) + 32
  const pointAt = (series: number, index: number) => points[series]?.[index]

  return {
    chart: {
      type: "rangeBar", height, width: "100%", background: "transparent", fontFamily: "inherit", foreColor: MUTED,
      toolbar: { show: false }, zoom: { enabled: false }, selection: { enabled: false }, animations: { enabled: false },
      accessibility: { keyboard: { enabled: true } },
      events: {
        dataPointSelection: (_: unknown, __: unknown, at?: { seriesIndex: number; dataPointIndex: number }) => {
          const p = at && pointAt(at.seriesIndex, at.dataPointIndex)
          if (p?.bar?.started && p.lane.clickable) onOpen?.(p.bar.nodeId, p.bar.attempt)
        },
      },
    },
    series: SERIES.map((s, i) => ({ name: s.id, data: data[i]! })),
    colors: SERIES.map(s => s.color),
    fill: { opacity: 1, type: SERIES.map(s => s.fill), pattern: { style: SERIES.map(s => s.style ?? "verticalLines") as never, width: 6, height: 6, strokeWidth: 2 } },
    stroke: { show: true, width: 1, colors: SERIES.map(s => (s.fill === "pattern" ? s.color : "transparent")) },
    plotOptions: { bar: { horizontal: true, rangeBarGroupRows: true, barHeight: "50%", borderRadius: 3 } },
    dataLabels: { enabled: false },
    legend: { show: false },
    grid: { padding: { left: 0, right: 8 }, yaxis: { lines: { show: false } } },
    states: { hover: { filter: { type: "none" } }, active: { filter: { type: "none" } } },
    xaxis: {
      type: "numeric", position: "top", min: tl.from, max: tl.to + sliver * 2, tickAmount: 6,
      labels: { formatter: (v: string) => formatDuration(Math.max(0, Number(v) - tl.from)) },
      axisBorder: { show: false }, axisTicks: { show: false },
    },
    yaxis: { labels: { show: false } },
    annotations: {
      xaxis: [
        ...tl.markers.map(m => ({ x: m.at, borderColor: MUTED, strokeDashArray: 4, label: { text: `${MARKER_ICON[m.kind]} ${m.label}`, orientation: "horizontal", position: "top", style: { background: "var(--color-base-300)", color: "var(--color-base-content)" } } })),
        ...(tl.live ? [{ x: tl.to, borderColor: "var(--color-base-content)", strokeDashArray: 0, borderWidth: 1.5, label: { text: "now", orientation: "horizontal", position: "top" } }] : []),
      ],
    },
    tooltip: {
      shared: false, intersect: true,
      custom: ({ seriesIndex, dataPointIndex }: { seriesIndex: number; dataPointIndex: number }) => {
        const p = pointAt(seriesIndex, dataPointIndex)
        if (!p?.bar) return p?.lane.run ? tip({ title: "Run", figures: [[{ name: "duration", value: formatDuration(tl.to - tl.from) }]] }) : ""
        const { title, figures } = barTip(p.lane, p.bar)

        return tip({ title, color: p.segment ? SEGMENT_COLOR[p.segment.kind] : undefined, figures: [figures], hint: p.lane.clickable && p.bar.started ? "Click to open this attempt" : undefined })
      },
    },
  }
}
