// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { LimitChange, NodeLimitsInForce, SetLimitsResult } from "../lib/api.ts"
import { PENDING_TIMEOUT_MS } from "../lib/usePendingLimit.ts"
import { NodeLimits } from "./NodeLimits.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const setLimits = vi.fn<(id: string, change: LimitChange) => Promise<SetLimitsResult>>()
vi.mock("../lib/api.ts", () => ({ api: { setLimits: (id: string, change: LimitChange) => setLimits(id, change) } }))

const own: NodeLimitsInForce = { budgetUsd: 2, maxAttempts: 5, flow: { budgetUsd: 2, maxAttempts: 5 } }
const onChanged = vi.fn()

let host: HTMLDivElement
let unmount = () => {}
let render: (limits: NodeLimitsInForce, finished?: boolean) => void

beforeEach(() => {
  setLimits.mockReset().mockResolvedValue({ kind: "applied", limits: { runId: "r1", spentUsd: 0, budget: { usd: 13, flowUsd: 13 }, nodes: {} } })
  onChanged.mockReset()
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove() }
  render = (limits, finished = false) => act(() => root.render(<NodeLimits runId="r1" nodeId="build" limits={limits} spentUsd={3.1} totalUsd={5.1} attemptsUsed={2} finished={finished} onChanged={onChanged} />))
})
afterEach(() => unmount())

const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
const named = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent?.trim() === text)!
const field = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
function type(label: string, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(label), value)
    field(label).dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("NodeLimits", () => {
  it("shows what the Node has spent over all its attempts beside this attempt's", () => {
    render(own)
    expect(host.textContent).toContain("$3.10 this attempt")
    expect(host.textContent).toContain("$5.10 in all")
  })


  it("shows the Node's budget, a cap on each attempt, against this attempt's spend, and attempts used of allowed", () => {
    render(own)
    expect(field("Node budget").value).toBe("2")
    expect(host.textContent).toContain("$3.10 this attempt")
    expect(host.textContent).toContain("attempt 2 of 5")
  })

  it("strikes through the Flow's value beside one changed for this Run", () => {
    render(own)
    expect(host.querySelector(".line-through")).toBeNull()
    expect(host.querySelector(".badge")).toBeNull()
    render({ ...own, budgetUsd: 8, maxAttempts: 6, by: "sam", at: "2026-12-20T21:14:00Z" })
    expect([...host.querySelectorAll(".line-through")].map(s => s.textContent)).toEqual(["$2", "5"])
    expect(host.querySelector(".badge")?.textContent).toBe("this Run")
  })

  it("applies new attempts to this Run", async () => {
    render(own)
    type("Attempts", "6")
    await click(named("Apply to this Run"))
    expect(setLimits).toHaveBeenCalledWith("r1", { nodes: { build: { maxAttempts: 6 } } })
    expect(onChanged).toHaveBeenCalled()
  })

  it("applies a new budget to this Run", async () => {
    render(own)
    type("Node budget", "8")
    await click(named("Apply to this Run"))
    expect(setLimits).toHaveBeenCalledWith("r1", { nodes: { build: { budgetUsd: 8 } } })
  })

  it("refuses a budget below what this attempt has spent and posts nothing", async () => {
    render(own)
    type("Node budget", "3")
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("$3.10")
    expect(named("Apply to this Run").disabled).toBe(true)
  })

  it("shows a queued change as pending until the Run's limits show it", async () => {
    setLimits.mockResolvedValue({ kind: "queued" })
    render(own)
    type("Attempts", "6")
    await click(named("Apply to this Run"))
    expect(host.textContent).toContain("waiting for the process driving the Run")
    render({ ...own, maxAttempts: 6, by: "sam" })
    expect(host.textContent).not.toContain("waiting for the process driving the Run")
    expect(host.textContent).not.toContain("Not applied")
  })

  it("stops waiting, says so and allows Apply again when the limits move to another value than the queued one", async () => {
    setLimits.mockResolvedValue({ kind: "queued" })
    render(own)
    type("Attempts", "6")
    await click(named("Apply to this Run"))
    expect(named("Apply to this Run").disabled).toBe(true)
    render({ ...own, maxAttempts: 9, by: "sam" })
    expect(host.textContent).not.toContain("waiting for the process driving the Run")
    expect(host.textContent).toContain("Not applied")
    type("Attempts", "10")
    expect(named("Apply to this Run").disabled).toBe(false)
    expect(host.textContent).not.toContain("Not applied")
  })

  it("stops waiting for a queued change after a while, and says it wasn't applied", async () => {
    vi.useFakeTimers()
    try {
      setLimits.mockResolvedValue({ kind: "queued" })
      render(own)
      type("Attempts", "6")
      await click(named("Apply to this Run"))
      expect(host.textContent).toContain("waiting for the process driving the Run")
      act(() => { vi.advanceTimersByTime(PENDING_TIMEOUT_MS) })
      expect(host.textContent).not.toContain("waiting for the process driving the Run")
      expect(host.textContent).toContain("Not applied")
      type("Attempts", "6")
      expect(named("Apply to this Run").disabled).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it("colours only the input whose value is refused", () => {
    render(own)
    type("Node budget", "3")
    expect(field("Node budget").closest("label")?.classList.contains("input-error")).toBe(true)
    expect(field("Attempts").closest("label")?.classList.contains("input-error")).toBe(false)
    type("Node budget", "2")
    type("Attempts", "1")
    expect(field("Node budget").closest("label")?.classList.contains("input-error")).toBe(false)
    expect(field("Attempts").closest("label")?.classList.contains("input-error")).toBe(true)
  })

  it("clears pending when the Run's limits already show the change before the POST answers", async () => {
    let answer = (_r: SetLimitsResult) => {}
    setLimits.mockReturnValue(new Promise(resolve => { answer = resolve }))
    render(own)
    type("Attempts", "6")
    await click(named("Apply to this Run"))
    render({ ...own, maxAttempts: 6, by: "sam" })
    await act(async () => answer({ kind: "queued" }))
    expect(host.textContent).not.toContain("waiting for the process driving the Run")
  })

  it("offers no second change while one is queued, so the pending one is the one shown", async () => {
    setLimits.mockResolvedValue({ kind: "queued" })
    render({ ...own, maxAttempts: 6, by: "sam" })
    type("Attempts", "7")
    await click(named("Apply to this Run"))
    type("Attempts", "8")
    expect(named("Apply to this Run").disabled).toBe(true)
    expect(named("Reset to Flow").disabled).toBe(true)
  })

  it("draws a bounded number of attempt marks however many attempts are allowed", () => {
    render({ ...own, maxAttempts: 1_000_000_000, flow: { ...own.flow, maxAttempts: 1_000_000_000 } })
    expect(host.textContent).toContain("attempt 2 of 1000000000")
    expect(host.querySelectorAll('[aria-label="Limits"] .h-1.w-4').length).toBeLessThanOrEqual(20)
  })

  it("shows the limits but no editing once the Run has finished", () => {
    render(own, true)
    expect(host.textContent).toContain("attempt 2 of 5")
    expect(host.querySelector("input")).toBeNull()
    expect(named("Apply to this Run")).toBeUndefined()
  })
})
