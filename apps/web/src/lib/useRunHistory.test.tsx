// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RunDetail, RunSummary } from "./runLog.ts"
import { forgetRunHistory, useRunHistory } from "./useRunHistory.ts"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const runs = vi.fn<() => Promise<RunSummary[]>>()
const detail = vi.fn<(id: string) => Promise<RunDetail>>()
vi.mock("./api.ts", () => ({ api: { runs: async () => ({ items: await runs(), since: "s" }), run: (id: string) => detail(id) } }))

const run = (id: string, over: Partial<RunSummary> = {}): RunSummary => ({
  id, flowId: "f", flowVersion: 1, status: "succeeded", startedAt: `2026-12-17T09:0${id.slice(1)}:00Z`, finishedAt: `2026-12-17T09:0${id.slice(1)}:30Z`, ...over,
})
const spent = (summary: RunSummary, costUsd: number): RunDetail => ({
  ...summary, events: [{ runId: summary.id, seq: 1, at: summary.startedAt, kind: "node.finished", nodeId: "a", costUsd }],
})

let seen: ReturnType<typeof useRunHistory>
function Probe({ flowId }: { flowId: string }) {
  seen = useRunHistory(flowId)
  return null
}

let unmount = () => {}
beforeEach(() => {
  runs.mockReset()
  detail.mockReset()
  forgetRunHistory()
  detail.mockImplementation(async id => spent(run(id), Number(id.slice(1))))
})
afterEach(() => {
  unmount()
  unmount = () => {}
})

async function mount(flowId = "f") {
  const root = createRoot(document.createElement("div"))
  unmount = () => act(() => root.unmount())
  await act(async () => root.render(<Probe flowId={flowId} />))
}

describe("useRunHistory", () => {
  it("is loading until the Runs are read", async () => {
    let answer = (_: RunSummary[]) => {}
    runs.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await mount()
    expect(seen).toEqual({ state: "loading" })

    await act(async () => answer([]))
    expect(seen).toEqual({ state: "none" })
  })

  it("gives a point for each of the Flow's finished Runs, oldest first, with its cost from its events", async () => {
    runs.mockResolvedValue([run("r2", { status: "failed" }), run("r1"), run("r3", { flowId: "g" }), run("r4", { status: "running", finishedAt: undefined })])
    await mount()

    expect(seen.state).toBe("ready")
    expect(seen.state === "ready" && seen.points.map(p => [p.id, p.status, p.costUsd, p.durationMs])).toEqual([
      ["r1", "succeeded", 1, 30_000],
      ["r2", "failed", 2, 30_000],
    ])
    expect(detail.mock.calls.map(c => c[0]).sort()).toEqual(["r1", "r2"])
  })

  it("has none when the Flow's only Runs are still going", async () => {
    runs.mockResolvedValue([run("r4", { status: "running", finishedAt: undefined })])
    await mount()

    expect(seen).toEqual({ state: "none" })
    expect(detail).not.toHaveBeenCalled()
  })

  it("reads a finished Run's events once, however often the chart is opened", async () => {
    runs.mockResolvedValue([run("r1")])
    await mount()
    unmount()

    runs.mockResolvedValue([run("r2"), run("r1")])
    await mount()

    expect(detail.mock.calls.map(c => c[0])).toEqual(["r1", "r2"])
    expect(seen.state === "ready" && seen.points.map(p => p.costUsd)).toEqual([1, 2])
  })

  it("says why when the server can't be read", async () => {
    runs.mockRejectedValue(new Error("offline"))
    await mount()

    expect(seen).toEqual({ state: "error", message: "offline" })
  })

  it("reads a Run again after reading it failed", async () => {
    runs.mockResolvedValue([run("r1")])
    detail.mockRejectedValueOnce(new Error("offline"))
    await mount()
    expect(seen.state).toBe("error")
    unmount()

    await mount()
    expect(seen.state).toBe("ready")
  })
})
