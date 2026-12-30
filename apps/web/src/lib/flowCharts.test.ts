import { describe, expect, it, vi } from "vitest"
import type { DayStats } from "./api.ts"
import { barsOptions, endingsOptions, headroomOptions, historyOptions, roundMax, sparkOptions, trendOptions } from "./flowCharts.ts"
import { tip } from "./chartTip.ts"
import { describeMarker, markersOf, type VersionStats } from "./flowStats.ts"

const daily: DayStats[] = ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21"].map((day, i) => ({
  day, runs: i, avgCostUsd: i ? 0.5 + i / 10 : null, successRate: i ? 0.8 : null, tokensIn: null, tokensOut: null, cacheRate: null,
}))
const version = (v: number, liveAt: string, successRate: number, avgCostUsd: number): VersionStats => ({ version: v, runs: 6, successRate, medianSec: 60, avgCostUsd, liveAt })
const versions = [version(3, "2026-12-20T09:00:00Z", 0.9, 0.4), version(2, "2026-12-17T23:00:00Z", 0.6, 0.8)]

type Custom = (at: { dataPointIndex: number; seriesIndex: number }) => string
const tipOf = (options: { tooltip?: unknown }, dataPointIndex: number, seriesIndex = 0) => (options.tooltip as { custom: Custom }).custom({ dataPointIndex, seriesIndex })

const textOf = (options: { tooltip?: unknown }, i: number) => tipOf(options, i).replace(/<[^>]+>/g, " ").replaceAll("&#39;", "'").replace(/\s+/g, " ").trim()

describe("trendOptions", () => {
  const data = (days: DayStats[]) => (trendOptions(days, [], 90).series as { data: (number | null)[] }[]).map(s => s.data)

  it("stacks each day's Runs by how they ended, with the average cost on a scale of its own", () => {
    expect(data(daily)).toEqual([[0, 1, 2, 2, 3, 4, 5], [0, 0, 0, 1, 1, 1, 1], [0, 0, 0, 0, 0, 0, 0], daily.map(d => d.avgCostUsd)])
    expect(trendOptions(daily, [], 90).yaxis).toMatchObject([{ min: 0, max: 6 }, { min: 0, max: 2, opposite: true, seriesName: "Average cost" }])
  })

  it("doesn't count a Run still going as one that failed", () => {
    const day = (over: Partial<DayStats>) => ({ ...daily[1]!, ...over })

    expect(data([day({ runs: 5, finished: 4, successRate: 0.75 }), day({ runs: 1, successRate: null })]).slice(0, 3)).toEqual([[3, 0], [1, 0], [1, 1]])
  })

  it("names the versions that went live on a day by one line, and says what changed in that day's tooltip", () => {
    const options = trendOptions(daily, [...versions, version(4, "2026-12-20T15:00:00Z", 0.9, 0.4)], 90)

    expect(options.annotations!.xaxis!.map(a => [a.x, a.label!.text])).toEqual([["2026-12-17", "v2"], ["2026-12-20", "v3–4"]])
    expect(textOf(options, 5)).toMatch(/Went live.* v3 90% ▲50% \$0\.40 ▼50% 1\.0m v4 90%/)
    expect(textOf(options, 4)).not.toContain("Went live")
  })

  it("says how a day's Runs ended and what they cost, leaving out what didn't happen", () => {
    const options = trendOptions(daily, [], 90)

    expect(textOf(options, 5)).toBe("20 Dec 5 Runs Succeeded 4 Didn't succeed 1 Success rate 80% Average cost $1.00")
    expect(textOf(options, 1)).not.toContain("Didn't succeed")
    expect(textOf(options, 0)).toBe("15 Dec 0 Runs")
    expect(textOf(trendOptions([{ ...daily[1]!, successRate: null, avgCostUsd: null }], [], 90), 0)).toBe("16 Dec 1 Run Not finished 1")
  })
})

it("says what each version changed from the one before", () => {
  expect(markersOf(daily, versions).map(describeMarker)[1]).toMatch(/^v3 went live.*success ▲50%.*cost ▼50%/)
})

it("draws how Runs ended as shares, and labels only those wide enough", () => {
  const options = endingsOptions([{ status: "succeeded", color: "green", runs: 97 }, { status: "stuck", color: "pink", runs: 3 }], 28)
  const label = options.dataLabels!.formatter as unknown as (v: number, at: { seriesIndex: number }) => string

  expect([0, 1].map(seriesIndex => label(0, { seriesIndex }))).toEqual(["97%", ""])
  expect(tipOf(options, 0, 1)).toContain("3 of 100")
})

it("opens the row whose bar is clicked", () => {
  const pick = vi.fn()
  const options = barsOptions([{ name: "a", value: 2, color: "red", figures: [] }, { name: "b", value: 1, color: "red", figures: [] }], pick)
  options.chart!.events!.dataPointSelection!({} as never, undefined, { dataPointIndex: 1 } as never)

  expect(pick).toHaveBeenCalledWith(1)
})

it("keeps room for a Run that went over its budget", () => {
  expect(headroomOptions({ runsWithBudget: 3, hit: 2, maxUsedPct: 140, medianUsedPct: 93 }, 16).xaxis!.max).toBeGreaterThan(140)
})

it("escapes what Flows and Runs name in a tooltip", () => {
  expect(tip({ title: "<img onerror=x>", aside: "<i>", note: "<b", figures: [[{ name: "a & b", value: "<u>" }]], hint: "<s>" })).not.toMatch(/<img|<i>|<b(?!>| )|a & b|<u>|<s>/)
})

it("ends a scale at a round number just over the data", () => {
  expect([53, 62.5, 100, 0.13].map(v => roundMax([null, v], 0.02))).toEqual([60, 80, 100, 0.2])
  expect(roundMax([null], 2)).toBe(2)
})

describe("sparkOptions", () => {
  const data = (bars: number[], on = true) => (sparkOptions(bars, on, 24).series as { data: { y: number; fillColor: string }[] }[])[0]!.data

  it("measures each day against the busiest, with a hairline for a day with no Runs", () => {
    expect(data([0, 5, 10]).map(d => d.y)).toEqual([0.4, 5, 10])
    expect(data([0, 5])[0]!.fillColor).not.toBe(data([0, 5])[1]!.fillColor)
  })

  it("greys a Flow that is off", () => {
    expect(data([5], false)[0]!.fillColor).not.toBe(data([5])[0]!.fillColor)
  })
})

describe("historyOptions", () => {
  const points = [
    { id: "aaaaaaaa-1111", subject: "T-90 <b>Costs</b>", status: "succeeded", startedAt: "2026-12-17T09:00:00Z", durationMs: 192_000, costUsd: 0.42 },
    { id: "bbbbbbbb-2222", status: "failed", startedAt: "2026-12-18T09:00:00Z", durationMs: 61_000, costUsd: 1.5 },
  ]
  const shown = (kind: "cost" | "duration", picked: string[] = []) => historyOptions(kind, points, 88, id => picked.push(id))
  const hover = (i: number) => (shown("cost").tooltip!.custom as (at: object) => string)({ dataPointIndex: i, seriesIndex: 0 })

  it("draws each Run's cost, or how long it took, in the colour of how it ended", () => {
    expect((shown("cost").series as { data: number[] }[])[0]!.data).toEqual([0.42, 1.5])
    expect((shown("duration").series as { data: number[] }[])[0]!.data).toEqual([192_000, 61_000])
    expect(shown("cost").markers!.discrete!.map(d => d.fillColor)).toEqual(["var(--color-success)", "var(--color-error)"])
  })

  it("says which Run a point is, with its ticket only when it has one", () => {
    for (const part of ["aaaaaaaa", "T-90 &#60;b", "$0.42", "3m 12s", "succeeded"]) expect(hover(0)).toContain(part)
    expect(hover(1)).not.toContain("T-90")
  })

  it("opens the Run whose point is clicked, and nothing for a click beside them", () => {
    const picked: string[] = []
    const { markerClick } = shown("cost", picked).chart!.events!
    markerClick!({} as MouseEvent, undefined, { seriesIndex: 0, dataPointIndex: 1 } as never)
    markerClick!({} as MouseEvent, undefined, { seriesIndex: 0, dataPointIndex: -1 } as never)

    expect(picked).toEqual(["bbbbbbbb-2222"])
  })
})
