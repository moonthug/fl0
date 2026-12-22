// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import type { WeekStats } from "../lib/api.ts"
import { WeekOnWeek } from "./WeekOnWeek.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let unmount = () => {}
afterEach(() => unmount())

function mount(last: WeekStats, prior: WeekStats) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(<WeekOnWeek last={last} prior={prior} />))
  unmount = () => { act(() => root.unmount()); host.remove() }

  return (name: string) => host.querySelector<HTMLElement>(`[data-week="${name}"]`)!
}

const week = (over: Partial<WeekStats>): WeekStats => ({ runs: 10, successRate: 0.8, costPerRunUsd: 1, medianSec: 600, ...over })

describe("WeekOnWeek", () => {
  it("points a rise in cost up, and marks it worse", () => {
    const arrow = mount(week({ costPerRunUsd: 1.5 }), week({}))("cost")
    expect(arrow.textContent).toContain("▲")
    expect(arrow.querySelector("[aria-label]")!.getAttribute("aria-label")).toBe("worse than the 7 days before")
  })

  it("points a rise in success up, and marks it better", () => {
    const arrow = mount(week({ successRate: 0.9 }), week({}))("success")
    expect(arrow.textContent).toContain("▲")
    expect(arrow.querySelector("[aria-label]")!.getAttribute("aria-label")).toBe("better than the 7 days before")
  })

  it("marks a lower median time better", () => {
    const arrow = mount(week({ medianSec: 300 }), week({}))("time")
    expect(arrow.textContent).toContain("▼")
    expect(arrow.querySelector("[aria-label]")!.getAttribute("aria-label")).toBe("better than the 7 days before")
  })

  it("shows no arrow when a week has nothing to compare", () => {
    const get = mount(week({ successRate: null }), week({ costPerRunUsd: null }))
    expect(get("success").querySelector("[aria-label]")).toBeNull()
    expect(get("cost").querySelector("[aria-label]")).toBeNull()
  })
})
