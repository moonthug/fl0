// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { StopResult } from "../lib/api.ts"
import type { RunDetail, RunSummary } from "../lib/runLog.ts"
import { emptyOverlay } from "../lib/runOverlay.ts"
import { StopRunButton } from "./StopRunButton.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const stop = vi.fn<(id: string) => Promise<StopResult>>()
const detail = vi.fn<(id: string) => Promise<RunDetail>>()
vi.mock("../lib/api.ts", () => ({
  api: { stop: (id: string) => stop(id), run: (id: string) => detail(id) },
  socketUrl: (id: string) => `ws://test/ws/runs/${id}`,
}))

class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onclose?: () => void
  closed = false
  constructor(readonly url: string) { FakeSocket.all.push(this) }
  close() { this.closed = true }
  send(e: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify({ runId: "r1", seq: 0, at: "2026-12-17T10:00:00.000Z", ...e }) }) }
}

const run = (status: string): RunSummary => ({ id: "r1", flowId: "ticket", flowVersion: 3, status, startedAt: "2026-12-17T10:00:00.000Z" })
const spent = (costUsd: number): RunDetail => ({ ...run("running"), events: [{ runId: "r1", seq: 1, at: "2026-12-17T10:00:01.000Z", kind: "node.finished", nodeId: "plan", costUsd }] })

let host: HTMLDivElement
let unmount = () => {}
const onStopped = vi.fn()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] })
  vi.stubGlobal("WebSocket", FakeSocket)
  FakeSocket.all = []
  stop.mockReset().mockResolvedValue({ ok: true, asked: true, owner: "serve:1:abc" })
  detail.mockReset().mockResolvedValue(spent(0.42))
  onStopped.mockReset()
})
afterEach(() => {
  unmount()
  unmount = () => {}
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

let rerender: (props: Partial<Parameters<typeof StopRunButton>[0]>) => void
function render(status: string, more: Partial<Parameters<typeof StopRunButton>[0]> = {}) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove() }
  rerender = props => act(() => root.render(<StopRunButton run={run(status)} flowName="Ticket to PR" onStopped={onStopped} {...more} {...props} />))
  rerender({})
}

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const dialog = () => host.querySelector("dialog")
const named = (text: string) => [...host.querySelectorAll("dialog button")].find(b => b.textContent === text)!
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })) })

describe("StopRunButton", () => {
  it("shows on a Run that is running or waiting, and not on one that has finished", () => {
    for (const status of ["running", "waiting"]) {
      render(status)
      expect(button("Stop")?.getAttribute("title")).toBe("Stop")
      unmount()
    }
    for (const status of ["succeeded", "failed", "stopped", "stuck"]) {
      render(status)
      expect(host.querySelector("button")).toBeNull()
      unmount()
    }
    unmount = () => {}
  })

  it("asks first, naming the Flow and what the Run has spent, before anything is sent", async () => {
    render("running")
    expect(dialog()).toBeNull()

    await click(button("Stop")!)

    expect(detail).toHaveBeenCalledWith("r1")
    expect(dialog()!.textContent).toContain("Stop this Run of Ticket to PR?")
    expect(dialog()!.textContent).toContain("It has spent $0.42")
    expect(dialog()!.textContent).not.toMatch(/cancel/i)
    expect(stop).not.toHaveBeenCalled()
  })

  it("leaves the Run going when the person keeps it running", async () => {
    render("running")
    await click(button("Stop")!)
    await click(named("Keep running"))

    expect(dialog()).toBeNull()
    expect(stop).not.toHaveBeenCalled()
    expect(button("Stop")).not.toBeNull()
  })

  it("sends the stop once confirmed, then shows it is stopping until the Run's stream says it finished", async () => {
    render("running")
    await click(button("Stop")!)
    await click(named("Stop"))

    expect(stop).toHaveBeenCalledWith("r1")
    expect(dialog()).toBeNull()
    expect(button("Stop")).toBeNull()
    expect(button("Stopping")!.disabled).toBe(true)
    expect(FakeSocket.all.map(s => s.url)).toEqual(["ws://test/ws/runs/r1"])
    expect(onStopped).not.toHaveBeenCalled()

    act(() => {
      FakeSocket.all[0]!.send({ kind: "run.started" })
      FakeSocket.all[0]!.send({ kind: "run.finished", status: "stopped" })
      vi.advanceTimersByTime(20)
    })
    expect(onStopped).toHaveBeenCalledTimes(1)

    // The list's next read shows the Run stopped, and the button goes with it.
    rerender({ run: run("stopped") })
    expect(host.querySelector("button")).toBeNull()
  })

  it("takes what the Run has spent from the overlay it is given, and opens no stream of its own", async () => {
    const overlay = { ...emptyOverlay("r1"), costUsd: 1.5 }
    render("running", { overlay })
    await click(button("Stop")!)

    expect(detail).not.toHaveBeenCalled()
    expect(dialog()!.textContent).toContain("It has spent $1.50")

    await click(named("Stop"))
    expect(button("Stopping")).not.toBeNull()
    expect(FakeSocket.all).toEqual([])

    // The stream is ahead of the list: the button goes as soon as the overlay shows the Run finished.
    rerender({ overlay: { ...overlay, status: "stopped" } })
    expect(host.querySelector("button")).toBeNull()
  })

  it("shows the status a Run finished with in the meantime, not an error", async () => {
    stop.mockResolvedValue({ ok: false, finished: "succeeded" })
    render("running")
    await click(button("Stop")!)
    await click(named("Stop"))

    expect(host.querySelector("[role=status]")!.textContent).toBe("Already succeeded")
    expect(host.querySelector("[role=alert]")).toBeNull()
    expect(host.querySelector("button")).toBeNull()
    expect(onStopped).toHaveBeenCalledTimes(1)
  })

  it("says why a stop was refused, and can be tried again", async () => {
    stop.mockResolvedValue({ ok: false, error: "stop failed: 500" })
    render("running")
    await click(button("Stop")!)
    await click(named("Stop"))

    expect(dialog()!.querySelector("[role=alert]")!.textContent).toBe("stop failed: 500")
    expect(named("Stop")).toBeDefined()
  })

  it("says so when the server can't be reached, and can be tried again", async () => {
    stop.mockRejectedValueOnce(new Error("Failed to fetch"))
    render("running")
    await click(button("Stop")!)
    await click(named("Stop"))

    expect(dialog()!.querySelector("[role=alert]")!.textContent).toBe("Failed to fetch")
    expect((named("Stop") as HTMLButtonElement).disabled).toBe(false)

    await click(named("Stop"))
    expect(stop).toHaveBeenCalledTimes(2)
    expect(button("Stopping")).not.toBeNull()
  })

  it("still asks when what the Run has spent can't be read", async () => {
    detail.mockRejectedValue(new Error("/api/runs/r1: 500"))
    render("running")
    await click(button("Stop")!)

    expect(dialog()!.textContent).toContain("Stop this Run of Ticket to PR?")
    expect(dialog()!.textContent).not.toContain("It has spent")
  })
})
