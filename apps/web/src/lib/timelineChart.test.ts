import { describe, expect, it, vi } from "vitest"
import type { Bar, Timeline } from "./timeline.ts"
import { timelineOptions, type Lane } from "./timelineChart.ts"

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
})
