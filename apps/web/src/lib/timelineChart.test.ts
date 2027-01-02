import { readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"
import type { Bar, Timeline } from "./timeline.ts"
import { ROW, timeAxis, timelineOptions, type Lane } from "./timelineChart.ts"

const bar = (over: Partial<Bar>): Bar => ({ nodeId: "build", attempt: 1, started: true, from: 0, to: 60_000, segments: [{ kind: "running", from: 0, to: 60_000 }], ...over })
const tl: Timeline = { from: 0, to: 600_000, live: false, rows: [], markers: [], stopped: [] }
type Select = (e: unknown, c: unknown, at: { seriesIndex: number; dataPointIndex: number }) => void

function drawn(bars: Bar[]) {
  const onOpen = vi.fn()
  const options = timelineOptions([{ key: "build#1", name: "Build", bars, clickable: true } satisfies Lane], tl, onOpen)
  const series = (name: string) => options.series!.findIndex(s => (s as { name: string }).name === name)
  const data = (name: string) => (options.series![series(name)] as { data: { y: number[] }[] }).data
  const click = (name: string, i: number) => (options.chart!.events!.dataPointSelection as Select)(null, null, { seriesIndex: series(name), dataPointIndex: i })
  const tipOf = (name: string, i: number) => (options.tooltip!.custom as (at: object) => string)({ seriesIndex: series(name), dataPointIndex: i })

  return { onOpen, data, click, tipOf }
}

describe("timelineOptions", () => {
  it("doesn't open a bar that never started, as the attempts API has no attempt for it", () => {
    const { onOpen, click, tipOf } = drawn([bar({ started: false, attempt: 0, segments: [{ kind: "queued", from: 0, to: 60_000 }], stopped: true })])
    click("queued", 0)
    expect(onOpen).not.toHaveBeenCalled()
    expect(tipOf("queued", 0)).toContain("never started")
  })

  it("gives an attempt over in the same instant a sliver to click, keeping its duration in the tip", () => {
    const { onOpen, data, click, tipOf } = drawn([bar({ attempt: 2, from: 60_000, to: 60_000, segments: [] })])
    expect(data("running")).toHaveLength(1)
    expect(data("running")[0]!.y[1]).toBeGreaterThan(60_000)
    expect(tipOf("running", 0)).toContain("0s")
    click("running", 0)
    expect(onOpen).toHaveBeenCalledWith("build", 2)
  })

  it("draws only with colours declared for the whole page, not only inside the canvas", () => {
    const css = readFileSync(new URL("../app.css", import.meta.url), "utf8")
    const root = [...css.matchAll(/(?:^|\n):root\s*\{([^}]*)\}/g)].map(m => m[1]).join("\n")
    const tab = readFileSync(new URL("../components/RunTimelineTab.tsx", import.meta.url), "utf8")
    const options = JSON.stringify(timelineOptions([{ key: "a", name: "A", bars: [bar({})] }], tl))
    const used = new Set([...`${options}${tab}`.matchAll(/var\(--(state-[a-z-]+)\)/g)].map(m => m[1]))
    expect(used.size).toBeGreaterThan(0)
    for (const name of used) expect(root, `--${name}`).toMatch(new RegExp(`--${name}:\\s*#`))
  })

  it("fills its height with one 28px row per lane and no axis of its own, so bars line up with the names beside them", () => {
    const lanes: Lane[] = [{ key: "run", name: "Run", bars: [], run: true }, { key: "a", name: "A", bars: [bar({})] }, { key: "b", name: "B", bars: [bar({})] }]
    const options = timelineOptions(lanes, tl)
    expect(options.chart!.height).toBe(3 * ROW)
    expect(options.chart!.sparkline).toEqual({ enabled: true })
  })

  it("places the time axis's ticks and marker flags on the chart's own scale", () => {
    const axis = timeAxis({ ...tl, live: true, markers: [{ kind: "limit", at: 300_000, label: "build: agents 2" }] })
    expect(axis.ticks[0]).toEqual({ label: "0s", pct: 0 })
    expect(axis.ticks.length).toBeGreaterThan(2)
    expect(axis.markers[0]).toMatchObject({ kind: "limit", label: "build: agents 2" })
    expect(axis.markers[0]!.pct).toBeCloseTo((300_000 / axis.max) * 100)
    expect(axis.now).toBeCloseTo((600_000 / axis.max) * 100)
  })
})
