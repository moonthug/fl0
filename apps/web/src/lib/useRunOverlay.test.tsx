// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RunSummary } from "./runLog.ts"
import type { RunOverlay } from "./runOverlay.ts"
import { useRunOverlay } from "./useRunOverlay.ts"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const runs = vi.fn<() => Promise<RunSummary[]>>()
vi.mock("./api.ts", () => ({ api: { runs: () => runs() }, socketUrl: (id: string) => `ws://test/ws/runs/${id}` }))

class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onclose?: () => void
  closed = false
  constructor(readonly url: string) { FakeSocket.all.push(this) }
  close() { this.closed = true }
  send(e: Record<string, unknown>) { act(() => this.onmessage?.({ data: JSON.stringify({ runId: "", seq: 0, at: "2026-12-17T10:00:00.000Z", ...e }) })) }
  drop() { act(() => this.onclose?.()) }
}

const run = (id: string, startedAt: string): RunSummary => ({ id, flowId: "f", flowVersion: 1, status: "running", startedAt })

let seen: RunOverlay | undefined
function Probe({ flowId }: { flowId: string }) {
  seen = useRunOverlay(flowId)
  return null
}

let unmount = () => {}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("WebSocket", FakeSocket)
  FakeSocket.all = []
  seen = undefined
})
afterEach(() => {
  unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function mount() {
  const host = document.createElement("div")
  const root = createRoot(host)
  await act(async () => root.render(<Probe flowId="f" />))
  unmount = () => act(() => root.unmount())
}

const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(3000) })
const urls = () => FakeSocket.all.map(s => s.url)

describe("useRunOverlay", () => {
  it("folds the newest Run's Events as they arrive", async () => {
    runs.mockResolvedValue([run("old", "2026-12-17T09:00:00Z"), run("new", "2026-12-17T10:00:00Z")])
    await mount()

    expect(urls()).toEqual(["ws://test/ws/runs/new"])
    FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "a" })
    expect(seen?.runId).toBe("new")
    expect(seen?.nodes.a?.status).toEqual({ kind: "running" })
  })

  it("switches to a newer Run and ignores the old socket", async () => {
    runs.mockResolvedValue([run("r1", "2026-12-17T09:00:00Z")])
    await mount()
    const first = FakeSocket.all[0]!

    runs.mockResolvedValue([run("r1", "2026-12-17T09:00:00Z"), run("r2", "2026-12-17T10:00:00Z")])
    await poll()

    expect(urls()).toEqual(["ws://test/ws/runs/r1", "ws://test/ws/runs/r2"])
    expect(first.closed).toBe(true)
    first.send({ kind: "node.started", nodeId: "stale" })
    expect(seen?.runId).toBe("r2")
    expect(seen?.nodes.stale).toBeUndefined()
  })

  it("reopens the socket when it drops before run.finished, replaying from scratch", async () => {
    runs.mockResolvedValue([run("r1", "2026-12-17T09:00:00Z")])
    await mount()
    FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "a" })
    FakeSocket.all[0]!.drop()
    await poll()

    expect(urls()).toEqual(["ws://test/ws/runs/r1", "ws://test/ws/runs/r1"])
    FakeSocket.all[1]!.send({ kind: "node.started", nodeId: "a" })
    expect(seen?.nodes.a?.passes).toBe(1)
  })

  it("leaves a finished Run's socket closed", async () => {
    runs.mockResolvedValue([run("r1", "2026-12-17T09:00:00Z")])
    await mount()
    FakeSocket.all[0]!.send({ kind: "run.finished", status: "succeeded" })
    FakeSocket.all[0]!.drop()
    await poll()

    expect(urls()).toHaveLength(1)
    expect(seen?.status).toBe("succeeded")
  })

  it("closes the socket on unmount", async () => {
    runs.mockResolvedValue([run("r1", "2026-12-17T09:00:00Z")])
    await mount()
    unmount()
    unmount = () => {}
    expect(FakeSocket.all[0]!.closed).toBe(true)
  })
})
