// @vitest-environment happy-dom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RunEventView } from "./runLog.ts"
import type { RunOverlay } from "./runOverlay.ts"
import { announceRetry, useRun } from "./useRun.ts"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("./api.ts", () => ({ socketUrl: (id: string) => `ws://test/ws/runs/${id}` }))

class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onclose?: () => void
  closed = false
  constructor(readonly url: string) { FakeSocket.all.push(this) }
  close() { this.closed = true }
  send(e: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify({ runId: "", seq: 0, at: "2026-12-17T10:00:00.000Z", ...e }) }) }
  drop() { this.onclose?.() }
}

let seen: { overlay: RunOverlay; events: RunEventView[]; replayed: boolean }
let renders = 0
function Probe({ runId }: { runId: string }) {
  seen = useRun(runId)
  renders++
  return null
}

let root: Root
let unmount = () => {}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] })
  vi.stubGlobal("WebSocket", FakeSocket)
  FakeSocket.all = []
  renders = 0
})
afterEach(() => {
  unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount(runId = "r1") {
  root = createRoot(document.createElement("div"))
  act(() => root.render(<Probe runId={runId} />))
  unmount = () => act(() => root.unmount())
}

const frame = () => act(() => { vi.advanceTimersByTime(20) })
const wait = () => act(() => { vi.advanceTimersByTime(2000) })
const urls = () => FakeSocket.all.map(s => s.url)

describe("useRun", () => {
  it("says the replay is in once a frame passes with no new Events, however many frames the replay takes", () => {
    mount()
    const socket = FakeSocket.all[0]!
    expect(seen.replayed).toBe(false)
    socket.send({ kind: "run.started" })
    act(() => { vi.advanceTimersByTime(16) })
    expect(seen.events).toHaveLength(1)
    expect(seen.replayed).toBe(false)
    socket.send({ kind: "node.started", nodeId: "plan" })
    act(() => { vi.advanceTimersByTime(16) })
    expect(seen.events).toHaveLength(2)
    expect(seen.replayed).toBe(false)
    act(() => { vi.advanceTimersByTime(16) })
    expect(seen.replayed).toBe(true)
  })

  it("says the replay is in when the socket closes after an ended Run's Events", () => {
    mount()
    const socket = FakeSocket.all[0]!
    socket.send({ kind: "run.started" })
    socket.send({ kind: "run.finished", status: "succeeded" })
    act(() => socket.drop())
    act(() => { vi.advanceTimersByTime(16) })
    expect(seen.replayed).toBe(true)
  })

  it("folds the Run's Events and keeps them for the node log", () => {
    mount()

    expect(urls()).toEqual(["ws://test/ws/runs/r1"])
    expect(seen.overlay.runId).toBe("r1")
    FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "a" })
    FakeSocket.all[0]!.send({ kind: "node.log", nodeId: "a", entry: { kind: "text", text: "hi" } })
    frame()

    expect(seen.overlay.nodes.a?.status).toEqual({ kind: "running" })
    expect(seen.events.map(e => e.kind)).toEqual(["node.started", "node.log"])
  })

  it("reconnects a dropped socket of a retried Run, whose replay has a run.finished from before the retry", () => {
    mount()
    FakeSocket.all[0]!.send({ kind: "run.finished", status: "failed" })
    FakeSocket.all[0]!.send({ kind: "run.retried", from: "b", by: "alex" })
    frame()
    expect(seen.overlay.status).toBe("running")

    act(() => FakeSocket.all[0]!.drop())
    wait()
    expect(urls()).toEqual(["ws://test/ws/runs/r1", "ws://test/ws/runs/r1"])
  })

  it("opens a finished Run's stream again when the canvas retries it, and no other Run's", () => {
    mount()
    FakeSocket.all[0]!.send({ kind: "run.finished", status: "failed" })
    frame()

    act(() => announceRetry("r2"))
    expect(FakeSocket.all).toHaveLength(1)
    act(() => announceRetry("r1"))
    expect(urls()).toEqual(["ws://test/ws/runs/r1", "ws://test/ws/runs/r1"])
    expect(FakeSocket.all[0]!.closed).toBe(true)
  })

  it("shows the reopened stream's replay even when the old stream had a render pending", () => {
    mount()
    FakeSocket.all[0]!.send({ kind: "run.finished", status: "failed" })
    frame()
    FakeSocket.all[0]!.send({ kind: "node.log", nodeId: "a", entry: { kind: "text", text: "late" } })

    act(() => announceRetry("r1"))
    FakeSocket.all[1]!.send({ kind: "run.finished", status: "failed" })
    FakeSocket.all[1]!.send({ kind: "run.retried", from: "b", by: "alex" })
    frame()

    expect(seen.overlay.status).toBe("running")
  })

  it("renders a long replay once, not once an Event", () => {
    mount()
    const before = renders
    for (let i = 0; i < 300; i++) FakeSocket.all[0]!.send({ kind: "node.started", nodeId: `n${i}` })

    expect(renders).toBe(before)
    frame()
    expect(renders).toBe(before + 1)
    expect(seen.overlay.steps).toHaveLength(300)
    expect(seen.events).toHaveLength(300)
  })

  it("reconnects when the socket drops before run.finished, and rebuilds from the replay", () => {
    mount()
    FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "a" })
    frame()
    FakeSocket.all[0]!.drop()

    // What was shown stays while the socket is away.
    expect(seen.overlay.nodes.a?.passes).toBe(1)
    wait()
    expect(urls()).toEqual(["ws://test/ws/runs/r1", "ws://test/ws/runs/r1"])

    FakeSocket.all[1]!.send({ kind: "node.started", nodeId: "a" })
    FakeSocket.all[1]!.send({ kind: "node.finished", nodeId: "a", costUsd: 1 })
    frame()
    expect(seen.overlay.nodes.a).toEqual({ status: { kind: "finished" }, passes: 1 })
    expect(seen.overlay.costUsd).toBe(1)
    expect(seen.events).toHaveLength(2)
  })

  it("leaves a finished Run's socket closed", () => {
    mount()
    FakeSocket.all[0]!.send({ kind: "run.finished", status: "succeeded" })
    FakeSocket.all[0]!.drop()
    wait()

    expect(urls()).toHaveLength(1)
    expect(seen.overlay.status).toBe("succeeded")
  })

  it("starts afresh on another Run and ignores the old socket", () => {
    mount()
    const first = FakeSocket.all[0]!
    first.send({ kind: "node.started", nodeId: "a" })
    frame()

    act(() => root.render(<Probe runId="r2" />))
    expect(first.closed).toBe(true)
    expect(urls()).toEqual(["ws://test/ws/runs/r1", "ws://test/ws/runs/r2"])
    expect(seen.overlay).toMatchObject({ runId: "r2", nodes: {} })
    expect(seen.events).toEqual([])

    first.send({ kind: "node.started", nodeId: "stale" })
    first.drop()
    wait()
    expect(seen.overlay.nodes.stale).toBeUndefined()
    expect(urls()).toHaveLength(2)
  })

  it("closes the socket on unmount and does not reconnect", () => {
    mount()
    unmount()
    unmount = () => {}
    FakeSocket.all[0]!.drop()
    vi.advanceTimersByTime(2000)

    expect(FakeSocket.all[0]!.closed).toBe(true)
    expect(urls()).toHaveLength(1)
  })
})
