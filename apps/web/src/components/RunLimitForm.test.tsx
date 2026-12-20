// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { LimitChange, LimitsInForce, SetLimitsResult } from "../lib/api.ts"
import { RunLimitControl } from "./RunLimitForm.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const setLimits = vi.fn<(id: string, change: LimitChange) => Promise<SetLimitsResult>>()
vi.mock("../lib/api.ts", () => ({ api: { setLimits: (id: string, change: LimitChange) => setLimits(id, change) } }))

const limits = (usd: number): LimitsInForce => ({ runId: "r1", spentUsd: 12.1, budget: { usd, flowUsd: 13 }, nodes: {} })
const onChanged = vi.fn()

let host: HTMLDivElement
let unmount = () => {}
let render: (l: LimitsInForce) => void

beforeEach(() => {
  setLimits.mockReset()
  onChanged.mockReset()
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove() }
  render = l => act(() => root.render(<RunLimitControl limits={l} onChanged={onChanged} />))
  render(limits(13))
})
afterEach(() => unmount())

const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
const named = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent?.trim() === text || b.getAttribute("aria-label") === text)!
const input = () => host.querySelector<HTMLInputElement>('input[aria-label="Run budget"]')!
function type(value: string) {
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    set.call(input(), value)
    input().dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("RunLimitControl", () => {
  it("opens a form with the Run budget in force and the Flow's beside it", async () => {
    await click(named("Limit"))
    expect(input().value).toBe("13")
    expect(host.textContent).toContain("Flow: $13")
  })

  it("refuses a budget below what is spent, with the reason, and posts nothing", async () => {
    await click(named("Limit"))
    type("10")
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Can't be below the $12.10 already spent")
    expect(named("Save").disabled).toBe(true)
    await click(named("Save"))
    expect(setLimits).not.toHaveBeenCalled()
  })

  it("posts the new budget for the Run and closes once applied", async () => {
    setLimits.mockResolvedValue({ kind: "applied", limits: limits(30) })
    await click(named("Limit"))
    type("30")
    await click(named("Save"))
    expect(setLimits).toHaveBeenCalledWith("r1", { budgetUsd: 30 })
    expect(onChanged).toHaveBeenCalled()
    expect(host.querySelector('input[aria-label="Run budget"]')).toBeNull()
  })

  it("shows a queued change as pending until the Run's limits show it", async () => {
    setLimits.mockResolvedValue({ kind: "queued" })
    await click(named("Limit"))
    type("30")
    await click(named("Save"))
    expect(host.querySelector('[aria-label="Pending: waiting for the process driving the Run"]')).not.toBeNull()
    render(limits(13))
    expect(host.querySelector('[aria-label="Pending: waiting for the process driving the Run"]')).not.toBeNull()
    render(limits(30))
    expect(host.querySelector('[aria-label="Pending: waiting for the process driving the Run"]')).toBeNull()
  })

  it("shows the server's reason when it refuses", async () => {
    setLimits.mockResolvedValue({ kind: "refused", reason: "run r1 already succeeded" })
    await click(named("Limit"))
    type("30")
    await click(named("Save"))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("run r1 already succeeded")
  })
})
