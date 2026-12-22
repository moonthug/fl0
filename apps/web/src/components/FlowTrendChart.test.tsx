// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import type { DayStats } from "../lib/api.ts"
import type { VersionStats } from "../lib/flowStats.ts"
import { FlowTrendChart } from "./FlowTrendChart.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const daily: DayStats[] = ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21"].map((day, i) => ({
  day, runs: i, avgCostUsd: i ? 0.5 + i / 10 : null, successRate: i ? 0.8 : null, tokensIn: null, tokensOut: null, cacheRate: null,
}))
const version = (v: number, liveAt: string, successRate: number, avgCostUsd: number): VersionStats => ({ version: v, runs: 6, successRate, medianSec: 60, avgCostUsd, liveAt })

let unmount = () => {}
afterEach(() => unmount())

function mount(versions: VersionStats[], days = daily) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(<FlowTrendChart daily={days} versions={versions} />))
  unmount = () => { act(() => root.unmount()); host.remove() }

  return host
}

describe("FlowTrendChart", () => {
  it("draws a bar for each day's Runs, and a line each for cost and success", () => {
    const host = mount([])
    expect(host.querySelectorAll("[data-bar]")).toHaveLength(7)
    expect(host.querySelector("[data-line=cost]")).not.toBeNull()
    expect(host.querySelector("[data-line=success]")).not.toBeNull()
  })

  it("puts each version's dot on the day it went live, under that day's bar", () => {
    const host = mount([version(3, "2026-12-20T09:00:00Z", 0.9, 0.4), version(2, "2026-12-17T23:00:00Z", 0.6, 0.8)])
    const dots = [...host.querySelectorAll<SVGElement>("[data-marker]")]
    expect(dots.map(d => d.dataset.marker)).toEqual(["v2", "v3"])
    const barX = (i: number) => {
      const bar = host.querySelectorAll<SVGRectElement>("[data-bar]")[i]!
      return Number(bar.getAttribute("x")) + Number(bar.getAttribute("width")) / 2
    }
    expect(Number(dots[0]!.getAttribute("cx"))).toBeCloseTo(barX(2))
    expect(Number(dots[1]!.getAttribute("cx"))).toBeCloseTo(barX(5))
    expect(dots[1]!.querySelector("title")!.textContent).toMatch(/^v3 went live.*success ▲50%.*cost ▼50%/)
  })

  it("gives versions live on the same day a dot each, side by side within that day", () => {
    const host = mount([version(3, "2026-12-20T15:00:00Z", 0.9, 0.4), version(2, "2026-12-20T09:00:00Z", 0.6, 0.8)])
    const dots = [...host.querySelectorAll<SVGElement>("[data-marker]")]
    expect(dots.map(d => d.dataset.marker)).toEqual(["v2", "v3"])
    const [a, b] = dots.map(d => Number(d.getAttribute("cx")))
    const bar = host.querySelectorAll<SVGRectElement>("[data-bar]")[5]!
    const centre = Number(bar.getAttribute("x")) + Number(bar.getAttribute("width")) / 2
    expect(b! - a!).toBeGreaterThanOrEqual(10)
    expect((a! + b!) / 2).toBeCloseTo(centre)
  })

  it("draws a point for a day whose neighbours have no figure, so a lone value shows", () => {
    const lone = daily.map((d, i) => ({ ...d, runs: i === 3 ? 2 : 0, avgCostUsd: i === 3 ? 1 : null, successRate: i === 3 ? 0.5 : null }))
    const host = mount([], lone)
    expect(host.querySelectorAll("[data-point=cost]")).toHaveLength(1)
    expect(host.querySelectorAll("[data-point=success]")).toHaveLength(1)
  })

  it("names the version and its change on hover", () => {
    const host = mount([version(3, "2026-12-20T09:00:00Z", 0.9, 0.4), version(2, "2026-12-17T23:00:00Z", 0.6, 0.8)])
    const dot = host.querySelector<SVGElement>("[data-marker=v3]")!
    act(() => { dot.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })) })
    expect(host.querySelector("[role=tooltip]")!.textContent).toMatch(/v3 went live/)
  })
})
