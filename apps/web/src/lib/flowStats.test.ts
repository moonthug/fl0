import { describe, expect, it } from "vitest"
import type { FlowStats } from "./api.ts"
import { activity, bestVersion, cacheRate, formatTokens, markersOf, perRun, trendOf, comparedWith, cronText, delta, dollars, listFlows, shortTime, successRate, triggerChip, type VersionStats } from "./flowStats.ts"

const version = (v: number, runs: number, successRate: number | null = 1, avgCostUsd = 1, liveAt = "2026-01-01T00:00:00Z"): VersionStats => ({ version: v, runs, successRate, medianSec: 60, avgCostUsd, liveAt })
const WEEK = { runs: 0, successRate: null, costPerRunUsd: null, medianSec: null }
const NONE = { succeeded: 0, failed: 0, stuck: 0, stopped: 0, running: 0, waiting: 0 }

const flow = (id: string, more: Partial<FlowStats> = {}): FlowStats => ({
  id, name: id, version: 1, enabled: true, trigger: { kind: "manual", detail: "manual" }, runs: 1, byStatus: { ...NONE, succeeded: 1 },
  timeSec: { median: 60, p90: 60 }, costUsd: { total: 1, avg: 1, perSuccess: 1, wasted: 0 }, perDay: [1], daily: [], weekOnWeek: { last: WEEK, prior: WEEK }, lastRunAt: null, versions: [], nodes: [], endings: [], reworkRuns: 0, ...more,
})

describe("figures as they read", () => {
  it.each([[null, "—"], [0, "0s"], [59.4, "59s"], [59.6, "1.0m"], [942, "15.7m"], [3598, "1h 0m"], [5310, "1h 29m"], [7199, "2h 0m"]])("writes %s seconds as %s", (sec, text) => {
    expect(shortTime(sec)).toBe(text)
  })

  it.each([[null, "—"], [0, "$0"], [0.003, "<$0.01"], [0.08, "$0.08"], [6.448, "$6.45"], [1192.81, "$1,193"]])("writes %s dollars as %s", (usd, text) => {
    expect(dollars(usd)).toBe(text)
  })

  it("counts success over finished Runs only", () => {
    expect(successRate({ byStatus: { ...NONE, succeeded: 1, failed: 1, running: 5 } })).toBe(0.5)
    expect(successRate({ byStatus: { ...NONE, running: 5 } })).toBeNull()
  })

  it.each([["*/15 * * * *", "every 15 min"], ["0 * * * *", "hourly"], ["0 12 * * *", "daily at 12:00"], ["5 9 * * 1-5", "weekdays at 09:05"], ["0 9 1 * *", "0 9 1 * *"]])("reads the cron %s as %s", (cron, text) => {
    expect(cronText(cron)).toBe(text)
  })

  it("names a trigger by its kind", () => {
    expect(triggerChip({ kind: "adapter", detail: "adapter tracker issue.queue (concurrency=1)" })).toEqual({ kind: "adapter", text: "tracker · issue.queue", title: "tracker issue.queue (concurrency=1)" })
    expect(triggerChip({ kind: "cron", detail: "cron 0 12 * * *" })).toEqual({ kind: "cron", text: "daily at 12:00", title: "0 12 * * *" })
    expect(triggerChip({ kind: "manual", detail: "manual" }).text).toBe("Start Run")
    expect(triggerChip({ kind: "none", detail: "no trigger" })).toMatchObject({ kind: "manual", text: "no trigger" })
  })
})

describe("versions against each other", () => {
  it("compares with the last version of 5 Runs or more, and only from one with 5 itself", () => {
    const versions = [version(9, 5), version(8, 4), version(7, 6), version(6, 5)]
    expect(versions.map((_, i) => comparedWith(versions, i)?.version)).toEqual([7, undefined, 6, undefined])
  })

  it("gives a change as a percentage, ×N from double, and nothing under 5%", () => {
    expect(delta(1.5, 1, true)).toEqual({ up: true, better: false, text: "50%" })
    expect(delta(0.5, 1, true)).toEqual({ up: false, better: true, text: "50%" })
    expect(delta(0.9, 0.5, false)).toEqual({ up: true, better: true, text: "80%" })
    expect(delta(2.1, 1, true)?.text).toBe("2.1×")
    expect(delta(27.4, 1, true)?.text).toBe("27×")
    expect(delta(1.04, 1, true)).toBeUndefined()
  })

  it("shows a fall to nothing, and no change from nothing", () => {
    expect(delta(0, 0.5, false)).toEqual({ up: false, better: false, text: "100%" })
    expect(delta(1, 0, false)).toBeUndefined()
    expect(delta(null, 1, false)).toBeUndefined()
  })

  it("marks the version that succeeds most, the cheaper on a tie, among those with 5 Runs", () => {
    expect(bestVersion([version(4, 5, 0.9, 2), version(3, 9, 0.9, 1), version(2, 5, 0.5), version(1, 4, 1)])).toBe(3)
    expect(bestVersion([version(1, 50)])).toBeUndefined()
    expect(bestVersion([version(2, 5, 0), version(1, 3, 1)])).toBeUndefined()
  })
})

describe("activity", () => {
  it("ends every Flow's days today, so the sparklines line up", () => {
    const { days, bars } = activity([{ id: "old", perDay: [1, 0, 0, 0, 0, 0, 0, 2] }, { id: "new", perDay: [3] }, { id: "never", perDay: [] }])
    expect(days).toBe(8)
    expect(bars.get("new")).toEqual([0, 0, 0, 0, 0, 0, 0, 3])
    expect(bars.get("never")).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
  })

  it("adds days together past 30, losing no Run", () => {
    const { bars } = activity([{ id: "f", perDay: Array.from({ length: 100 }, () => 1) }])
    expect(bars.get("f")).toHaveLength(25)
    expect(bars.get("f")!.reduce((a, b) => a + b, 0)).toBe(100)
  })
})

describe("listFlows", () => {
  const list = [
    flow("b", { runs: 5, costUsd: { total: 5, avg: 1, perSuccess: 1, wasted: 0 } }),
    flow("a", { runs: 9, costUsd: { total: 27, avg: 3, perSuccess: 3, wasted: 0 } }),
    flow("none", { runs: 0, byStatus: NONE, timeSec: { median: null, p90: null }, costUsd: { total: 0, avg: 0, perSuccess: null, wasted: 0 } }),
  ]
  const ids = (view: Parameters<typeof listFlows>[1]) => listFlows(list, view).map(f => f.id)

  it("puts the dearest first, and a Flow with no figure last whichever way it is sorted", () => {
    expect(ids({})).toEqual(["a", "b", "none"])
    expect(ids({ sort: "cost", reverse: true })).toEqual(["b", "a", "none"])
    expect(ids({ sort: "name" })).toEqual(["a", "b", "none"])
    expect(ids({ sort: "runs", reverse: true })).toEqual(["none", "b", "a"])
  })

  it("searches names and ids, whatever the case", () => {
    expect(ids({ q: " NO " })).toEqual(["none"])
    expect(ids({ q: "zzz" })).toEqual([])
  })
})

describe("trends", () => {
  const days = ["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21"].map(day => ({ day, runs: 1, avgCostUsd: 1, successRate: 1, tokensIn: null, tokensOut: null, cacheRate: null }))

  it("puts each version's marker on the day it went live, and drops those live before the window", () => {
    const versions = [version(3, 5, 0.9, 0.5, "2026-12-20T23:59:00Z"), version(2, 5, 0.6, 1, "2026-12-18T00:30:00Z"), version(1, 5, 0.5, 1, "2026-11-01T00:00:00Z")]
    const markers = markersOf(days, versions)
    expect(markers.map(m => [m.index, m.version.version])).toEqual([[0, 2], [2, 3]])
    expect(markers[1]!.before?.version).toBe(2)
    expect(markersOf(days, [version(1, 5, 1, 1, "2026-12-21T08:00:00Z")])[0]).toMatchObject({ index: 3, before: undefined })
  })

  it.each([
    [0.9, 0.8, "higher", { up: true, better: true }],
    [0.7, 0.8, "higher", { up: false, better: false }],
    [2, 1, "lower", { up: true, better: false }],
    [30, 60, "lower", { up: false, better: true }],
  ] as const)("reads %s against %s, better when %s", (last, prior, when, trend) => {
    expect(trendOf(last, prior, when)).toEqual(trend)
  })

  it("gives no arrow without both weeks, or for no change", () => {
    expect(trendOf(null, 1, "higher")).toBeUndefined()
    expect(trendOf(1, null, "lower")).toBeUndefined()
    expect(trendOf(1, 1, "lower")).toBeUndefined()
  })

  it("writes tokens short, and — before any were recorded", () => {
    expect(formatTokens(undefined)).toBe("—")
    expect(formatTokens(null)).toBe("—")
    expect(formatTokens(850)).toBe("850")
    expect(formatTokens(12_400)).toBe("12.4k")
    expect(formatTokens(3_200_000)).toBe("3.2M")
    expect(cacheRate(undefined)).toBe("—")
    expect(cacheRate({ input: 100, output: 0, cacheRead: 300, cacheWrite: 0, runs: 1 })).toBe("75%")
    // Cache writes are input too: 3.8M read of 5.4M + 3.8M + 0.2M.
    expect(cacheRate({ input: 5_400_000, output: 0, cacheRead: 3_800_000, cacheWrite: 200_000, runs: 1 })).toBe("40%")
    expect(perRun(undefined, "input")).toBeNull()
    expect(perRun({ input: 100, output: 40, cacheRead: 0, cacheWrite: 0, runs: 2 }, "output")).toBe(20)
  })
})
