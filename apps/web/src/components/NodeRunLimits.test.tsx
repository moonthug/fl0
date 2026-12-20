// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { LimitChange, LimitsInForce, SetLimitsResult } from "../lib/api.ts"
import { NodeRunLimits } from "./NodeLimits.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const limits = vi.fn<(id: string) => Promise<LimitsInForce>>()
const setLimits = vi.fn<(id: string, change: LimitChange) => Promise<SetLimitsResult>>()
vi.mock("../lib/api.ts", () => ({
  api: { limits: (id: string) => limits(id), setLimits: (id: string, change: LimitChange) => setLimits(id, change) },
  socketUrl: (id: string) => `ws://test/ws/runs/${id}`,
}))

class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onclose?: () => void
  constructor(readonly url: string) { FakeSocket.all.push(this) }
  close() {}
  send(e: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify({ runId: "r1", seq: 0, at: "2026-12-20T21:14:00.000Z", ...e }) }) }
}

const inForce = (maxAttempts: number): LimitsInForce => ({
  runId: "r1", spentUsd: 1, budget: { usd: 13, flowUsd: 13 }, nodes: { build: { maxAttempts, flow: { maxAttempts: 5 }, ...(maxAttempts !== 5 && { by: "sam" }) } },
})

let host: HTMLDivElement
let unmount = () => {}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] })
  vi.stubGlobal("WebSocket", FakeSocket)
  FakeSocket.all = []
  limits.mockReset()
  setLimits.mockReset()
})
afterEach(() => {
  unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const send = (e: Record<string, unknown>) => act(async () => {
  FakeSocket.all[0]!.send(e)
  vi.advanceTimersByTime(20)
})

describe("NodeRunLimits in the Inspector", () => {
  it("follows the Run's events, so a queued change stops showing as pending once the Run applies it", async () => {
    // The read straight after the POST is too soon: the process driving the Run has not taken the change yet.
    limits.mockResolvedValueOnce(inForce(5)).mockResolvedValueOnce(inForce(5)).mockResolvedValue(inForce(6))
    setLimits.mockResolvedValue({ kind: "queued" })
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    unmount = () => { act(() => root.unmount()); host.remove() }
    await act(async () => root.render(<NodeRunLimits runId="r1" nodeId="build" finished={false} />))
    await send({ kind: "node.started", nodeId: "build" })

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Attempts"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "6")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => { [...host.querySelectorAll("button")].find(b => b.textContent === "Apply to this Run")!.click() })
    expect(setLimits).toHaveBeenCalledWith("r1", { nodes: { build: { maxAttempts: 6 } } })
    expect(host.textContent).toContain("waiting for the process driving the Run")

    await send({ kind: "run.limits", nodes: { build: { maxAttempts: 6 } }, by: "sam" })
    expect(host.textContent).not.toContain("waiting for the process driving the Run")
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Attempts"]')!.value).toBe("6")
  })

  it("counts only the attempts of a looped Node's current pass, so attempts can be lowered to it", async () => {
    limits.mockResolvedValue(inForce(3))
    setLimits.mockResolvedValue({ kind: "applied", limits: inForce(1) })
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    unmount = () => { act(() => root.unmount()); host.remove() }
    await act(async () => root.render(<NodeRunLimits runId="r1" nodeId="build" finished={false} />))
    await send({ kind: "node.started", nodeId: "build" })
    await send({ kind: "node.finished", nodeId: "build", costUsd: 0 })
    await send({ kind: "node.started", nodeId: "build" })
    expect(host.textContent).toContain("attempt 1 of 3")

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Attempts"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(host.textContent).not.toContain("Can't be below")
    await act(async () => { [...host.querySelectorAll("button")].find(b => b.textContent === "Apply to this Run")!.click() })
    expect(setLimits).toHaveBeenCalledWith("r1", { nodes: { build: { maxAttempts: 1 } } })
  })

  it("stops offering edits once the Run finishes while it is open", async () => {
    limits.mockResolvedValue(inForce(5))
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    unmount = () => { act(() => root.unmount()); host.remove() }
    await act(async () => root.render(<NodeRunLimits runId="r1" nodeId="build" finished={false} />))
    await send({ kind: "node.started", nodeId: "build" })
    expect(host.querySelector('input[aria-label="Attempts"]')).not.toBeNull()

    await send({ kind: "run.finished", status: "succeeded" })
    expect(host.querySelector('input[aria-label="Attempts"]')).toBeNull()
    expect([...host.querySelectorAll("button")].find(b => b.textContent === "Apply to this Run")).toBeUndefined()
  })
})
