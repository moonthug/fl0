// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import { OUTCOME_CLASS, type RunPoint } from "../lib/runHistory.ts"
import { RunHistoryChart } from "./RunHistoryChart.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const point = (id: string, status: string, over: Partial<RunPoint> = {}): RunPoint => ({
  id, status, startedAt: "2026-12-17T09:00:00Z", durationMs: 192_000, costUsd: 0.42, ...over,
})

const points = [
  point("aaaaaaaa-1111", "succeeded", { subject: "FL0-90 Cost history" }),
  point("bbbbbbbb-2222", "failed", { costUsd: 1.5, durationMs: 61_000 }),
  point("cccccccc-3333", "stuck"),
  point("dddddddd-4444", "stopped"),
]

let host: HTMLElement
let unmount = () => {}
afterEach(() => {
  unmount()
  unmount = () => {}
})

async function mount(shown = points) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => {
    act(() => root.unmount())
    host.remove()
  }
  await act(async () => root.render(<RunHistoryChart points={shown} />))
}

const chart = (name: string) => host.querySelector(`svg[aria-label="${name}"]`)!
const links = (name: string) => [...chart(name).querySelectorAll("a")]
const tooltip = () => host.querySelector('[role="tooltip"]')

describe("RunHistoryChart", () => {
  it("draws every Run once on the cost chart and once on the duration chart, in its outcome's colour", async () => {
    await mount()

    for (const name of ["Cost per run", "Duration per run"]) {
      const circles = links(name).map(a => a.querySelector("circle")!)
      expect(circles).toHaveLength(4)
      expect(circles.map(c => c.getAttribute("class")!.split(" ").find(k => k.startsWith("fill-")))).toEqual([
        OUTCOME_CLASS.succeeded, OUTCOME_CLASS.failed, OUTCOME_CLASS.stuck, OUTCOME_CLASS.stopped,
      ])
    }
  })

  it("puts a dearer Run higher than a cheaper one", async () => {
    await mount()
    const [cheap, dear] = links("Cost per run").map(a => Number(a.querySelector("circle")!.getAttribute("cy")))

    expect(dear).toBeLessThan(cheap!)
  })

  it("links each point to its Run and names it for a screen reader", async () => {
    await mount()
    const [first, second] = links("Cost per run")

    expect(first!.getAttribute("href")).toBe("#/runs/aaaaaaaa-1111")
    expect(first!.getAttribute("aria-label")).toBe("Run aaaaaaaa, FL0-90 Cost history, $0.42, 3m 12s, succeeded")
    expect(second!.getAttribute("aria-label")).toBe("Run bbbbbbbb, $1.50, 1m 1s, failed")
  })

  it("shows nothing about a Run until one is pointed at", async () => {
    await mount()

    expect(tooltip()).toBeNull()
  })

  it("shows the Run's id, ticket, cost, duration and outcome while its point is hovered", async () => {
    await mount()
    await act(async () => links("Cost per run")[0]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })))
    const text = tooltip()!.textContent!

    for (const part of ["aaaaaaaa", "FL0-90 Cost history", "$0.42", "3m 12s", "succeeded"]) expect(text).toContain(part)

    await act(async () => links("Cost per run")[0]!.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })))
    expect(tooltip()).toBeNull()
  })

  it("shows the same for a point reached by keyboard, with no ticket line when the Run has none", async () => {
    await mount()
    await act(async () => links("Duration per run")[1]!.dispatchEvent(new FocusEvent("focusin", { bubbles: true })))
    const text = tooltip()!.textContent!

    for (const part of ["bbbbbbbb", "$1.50", "1m 1s", "failed"]) expect(text).toContain(part)
    expect(text).not.toContain("FL0-90")
  })

  it("marks the hovered Run on both charts", async () => {
    await mount()
    await act(async () => links("Cost per run")[2]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })))

    for (const name of ["Cost per run", "Duration per run"]) {
      expect(links(name).map(a => a.hasAttribute("data-active"))).toEqual([false, false, true, false])
    }
  })

  it("names the four outcomes beside their colours", async () => {
    await mount()
    const legend = host.querySelector('[aria-label="Outcomes"]')!

    expect([...legend.querySelectorAll("li")].map(li => li.textContent)).toEqual(["succeeded", "failed", "stuck", "stopped"])
  })

  it("draws a single Run", async () => {
    await mount([points[0]!])

    expect(links("Cost per run")).toHaveLength(1)
    expect(Number.isFinite(Number(links("Cost per run")[0]!.querySelector("circle")!.getAttribute("cx")))).toBe(true)
  })
})
