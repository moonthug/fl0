// @vitest-environment happy-dom
import { act, memo } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RunSummary } from "./runLog.ts"
import { useRuns } from "./useRuns.ts"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const runs = vi.fn<() => Promise<RunSummary[]>>()
vi.mock("./api.ts", () => ({ api: { runs: () => runs() } }))

const run = (id: string, status = "running"): RunSummary => ({ id, flowId: "f", flowVersion: 1, status, startedAt: "2026-12-17T09:00:00Z" })

let seen: ReturnType<typeof useRuns>
let renders = 0
// Stands in for the list: memoised, so it renders again only when it is given another array.
const List = memo(function List(_props: { runs: RunSummary[] }) {
  renders++
  return null
})

function Probe() {
  seen = useRuns()
  return <List runs={seen.runs} />
}

let unmount = () => {}
beforeEach(() => {
  vi.useFakeTimers()
  runs.mockReset()
  renders = 0
})
afterEach(() => {
  unmount()
  unmount = () => {}
  vi.useRealTimers()
})

async function mount() {
  const root = createRoot(document.createElement("div"))
  unmount = () => act(() => root.unmount())
  await act(async () => root.render(<Probe />))
}

const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(3000) })
const refresh = expect.any(Function)

describe("useRuns", () => {
  it("is loading until the first answer", async () => {
    let answer = (_: RunSummary[]) => {}
    runs.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await mount()
    expect(seen).toEqual({ runs: [], loading: true, refresh })

    await act(async () => answer([run("r1")]))
    expect(seen).toEqual({ runs: [run("r1")], loading: false, refresh })
  })

  it("reads the Runs again every 3 seconds", async () => {
    runs.mockResolvedValue([run("r1")])
    await mount()

    runs.mockResolvedValue([run("r2"), run("r1", "succeeded")])
    await poll()

    expect(runs).toHaveBeenCalledTimes(2)
    expect(seen.runs.map(r => [r.id, r.status])).toEqual([["r2", "running"], ["r1", "succeeded"]])
  })

  it("reads the Runs at once when asked to, without waiting for the next poll", async () => {
    runs.mockResolvedValue([run("r1")])
    await mount()

    runs.mockResolvedValue([run("r1", "stopped")])
    await act(async () => seen.refresh())

    expect(runs).toHaveBeenCalledTimes(2)
    expect(seen.runs[0]!.status).toBe("stopped")
  })

  it("keeps the same list, so nothing given it renders again, when a poll changes nothing", async () => {
    runs.mockImplementation(async () => [run("r1")])
    await mount()
    const first = seen.runs
    const before = renders
    await poll()
    await poll()

    expect(seen.runs).toBe(first)
    expect(renders).toBe(before)
  })

  it("keeps the last good list while a poll fails, and clears the error when one works again", async () => {
    runs.mockResolvedValue([run("r1")])
    await mount()

    runs.mockRejectedValue(new Error("/api/runs: 500"))
    await poll()
    expect(seen).toEqual({ runs: [run("r1")], loading: false, error: "/api/runs: 500", refresh })

    runs.mockResolvedValue([run("r1")])
    await poll()
    expect(seen.error).toBeUndefined()
    expect(seen.runs).toEqual([run("r1")])
  })

  it("stops loading with an error when the first read fails", async () => {
    runs.mockRejectedValue(new Error("down"))
    await mount()

    expect(seen).toEqual({ runs: [], loading: false, error: "down", refresh })
  })

  it("polls once for the whole page, however many components read the Runs", async () => {
    runs.mockResolvedValue([run("r1")])
    const root = createRoot(document.createElement("div"))
    unmount = () => act(() => root.unmount())
    await act(async () => root.render(<><Probe /><Probe /><Probe /></>))
    await poll()

    expect(runs).toHaveBeenCalledTimes(2)
    expect(seen.runs).toEqual([run("r1")])
  })

  it("stops polling on unmount", async () => {
    runs.mockResolvedValue([run("r1")])
    await mount()
    unmount()
    unmount = () => {}
    await vi.advanceTimersByTimeAsync(9000)

    expect(runs).toHaveBeenCalledTimes(1)
  })
})
