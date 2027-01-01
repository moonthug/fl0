// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useChildRun, type ChildRunView } from "./useChildRun.ts"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("./api.ts", () => ({
  socketUrl: (id: string) => `ws://test/ws/runs/${id}`,
  api: { runFlow: async () => ({ exact: true, flow: { nodes: [{ id: "lint", type: "script", label: "Lint" }], edges: [] } }) },
}))

class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onclose?: () => void
  closed = false
  constructor(readonly url: string) { FakeSocket.all.push(this) }
  close() { this.closed = true }
  send(e: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify({ runId: "c1", seq: 0, at: "2027-01-01T10:00:00.000Z", ...e }) }) }
}

let seen: ChildRunView
function Probe({ runId, on }: { runId: string; on: boolean }) {
  seen = useChildRun(runId, on)
  return null
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] })
  vi.stubGlobal("WebSocket", FakeSocket)
  FakeSocket.all = []
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("opens the child's socket only while on and mounted, and closes it on unmount", async () => {
  const root = createRoot(document.createElement("div"))
  act(() => root.render(<Probe runId="c1" on={false} />))
  expect(FakeSocket.all).toHaveLength(0)

  act(() => root.render(<Probe runId="c1" on />))
  await act(async () => {})
  expect(FakeSocket.all.map(s => s.url)).toEqual(["ws://test/ws/runs/c1"])
  act(() => {
    FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "lint" })
    // The server sends lines masked, and they are shown as sent.
    FakeSocket.all[0]!.send({ kind: "node.log", nodeId: "lint", entry: { kind: "output", stream: "stdout", text: "token ***" } })
    vi.advanceTimersToNextFrame()
  })
  expect(seen.steps).toMatchObject([{ label: "Lint", state: "running", lines: ["token ***"] }])

  act(() => root.unmount())
  expect(FakeSocket.all[0]!.closed).toBe(true)
})

it("reads a finished child once when opened, and stays closed after its socket ends", async () => {
  const root = createRoot(document.createElement("div"))
  act(() => root.render(<Probe runId="c2" on={false} />))
  expect(FakeSocket.all).toHaveLength(0)
  act(() => root.render(<Probe runId="c2" on />))
  await act(async () => {})
  act(() => {
    FakeSocket.all[0]!.send({ kind: "run.finished", status: "succeeded" })
    FakeSocket.all[0]!.onclose?.()
    vi.advanceTimersByTime(5000)
  })
  expect(FakeSocket.all).toHaveLength(1)
  act(() => root.unmount())
})

it("follows only the current attempt's child of a running Subflow step, not one from an earlier visit", async () => {
  const { innerChild } = await import("./useChildRun.ts")
  const at = "2027-01-01T10:00:00Z"
  const e = (seq: number, kind: string, extra: Record<string, unknown> = {}) => ({ runId: "c", seq, at, kind, nodeId: "fix", ...extra })
  const child = (runId: string) => ({ entry: { kind: "child", index: 0, total: 1, runId, status: "running" } })
  const steps = [{ nodeId: "fix", label: "Fix", type: "subflow", state: "running" as const, visits: 2, lines: [], recent: [], startedAt: at }]
  const events = [e(1, "node.started"), e(2, "node.log", child("old")), e(3, "node.started")]
  expect(innerChild({ events, steps, status: "running", replayed: true })).toBeUndefined()
  expect(innerChild({ events: [...events, e(4, "node.log", child("new"))], steps, status: "running", replayed: true })).toBe("new")
})
