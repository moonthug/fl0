// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { RunSummary } from "../lib/runLog.ts"
import { RunList } from "./RunList.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CHILD_FLOW = { nodes: [{ id: "start", type: "trigger", label: "Start" }, { id: "review", type: "agent", label: "Review the diff" }], edges: [] }
vi.mock("../lib/api.ts", () => ({
  socketUrl: (id: string) => `ws://test/ws/runs/${id}`,
  api: { runFlow: async () => ({ exact: true, flow: CHILD_FLOW }), run: () => new Promise(() => {}), stop: vi.fn(), limits: vi.fn() },
}))

class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onclose?: () => void
  constructor(readonly url: string) { FakeSocket.all.push(this) }
  close() {}
  send(e: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify({ runId: "c1", seq: 0, at: "2026-12-17T09:59:00Z", ...e }) }) }
}

const run = (id: string, status: string, startedAt: string, more: Partial<RunSummary> = {}): RunSummary => ({ id, flowId: "ticket", flowVersion: 3, status, startedAt, ...more })

let unmount = () => {}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "Date"] })
  vi.setSystemTime(new Date("2026-12-17T10:00:00Z"))
  vi.stubGlobal("WebSocket", FakeSocket)
  FakeSocket.all = []
})
afterEach(() => {
  unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("names a running subflow round's running child Node where a finished round shows its outcome", async () => {
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove() }
  const list = [
    run("p", "running", "2026-12-17T09:40:00Z", { subject: "FL0-251 The header" }),
    run("c1", "running", "2026-12-17T09:55:00Z", { flowId: "review", flowVersion: 1, parent: { runId: "p", nodeId: "n" } }),
  ]
  await act(async () => root.render(<RunList runs={list} flowNames={{ ticket: "Ticket to PR", review: "Review" }} onSelect={() => {}} />))
  const line = () => host.querySelector("[data-subflow]")!

  expect(FakeSocket.all.map(s => s.url)).toEqual(["ws://test/ws/runs/c1"])
  act(() => { FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "review" }); vi.advanceTimersToNextFrame() })
  await act(async () => {})

  expect(line().textContent).toContain("Review the diff")
  expect(line().textContent).not.toContain("running")
})
