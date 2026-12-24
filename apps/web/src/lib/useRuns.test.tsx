// @vitest-environment happy-dom
import { act, memo } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RunsPage, RunsQuery, RunsSince } from "./api.ts"
import type { RunSummary } from "./runLog.ts"
import { useRuns } from "./useRuns.ts"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const runs = vi.fn<(query?: RunsQuery) => Promise<RunsPage>>()
const runsSince = vi.fn<(since: string) => Promise<RunsSince>>()
vi.mock("./api.ts", () => ({ api: { runs: (q?: RunsQuery) => runs(q), runsSince: (s: string) => runsSince(s) } }))

const run = (id: string, status = "running", startedAt = "2026-12-17T09:00:00Z"): RunSummary => ({ id, flowId: "f", flowVersion: 1, status, startedAt })
const at = (minute: number) => `2026-12-17T09:${String(minute).padStart(2, "0")}:00Z`

// The server: a newest page, the Runs still going, and older pages behind cursors.
function serve(pages: Record<string, RunsPage>, active: RunSummary[] = []) {
  runs.mockImplementation(async (q = {}) => {
    if (q.status) return { items: active, since: "s0" }
    if (q.run) return { items: Object.values(pages).flatMap(p => p.items).filter(r => r.id === q.run), since: "s0" }

    return pages[q.cursor ?? "first"]!
  })
}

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
  runsSince.mockReset()
  runsSince.mockResolvedValue({ items: [], since: "s0" })
  renders = 0
})
afterEach(() => {
  unmount()
  unmount = () => {}
  vi.useRealTimers()
})

async function mount(count = 1) {
  const root = createRoot(document.createElement("div"))
  unmount = () => act(() => root.unmount())
  await act(async () => root.render(<>{Array.from({ length: count }, (_, i) => <Probe key={i} />)}</>))
}

const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(3000) })
const listed = () => seen.runs.map(r => [r.id, r.status])

describe("useRuns", () => {
  it("is loading until the first answer", async () => {
    let answer = (_: RunsPage) => {}
    runs.mockImplementation(q => (q?.status ? Promise.resolve({ items: [], since: "s0" }) : new Promise(resolve => { answer = resolve })))
    await mount()
    expect(seen).toMatchObject({ runs: [], loading: true })

    await act(async () => answer({ items: [run("r1")], since: "s1" }))
    expect(seen).toMatchObject({ runs: [run("r1")], loading: false, more: false })
  })

  it("reads the newest page and every Run still going, however old", async () => {
    const old = run("r-old", "waiting", at(1))
    serve({ first: { items: [run("r3", "succeeded", at(30)), run("r2", "succeeded", at(20))], next: "c1", since: "s1" } }, [old])
    await mount()

    expect(listed()).toEqual([["r3", "succeeded"], ["r2", "succeeded"], ["r-old", "waiting"]])
    expect(seen.more).toBe(true)
  })

  it("polls only for what changed since its last answer, and merges it without duplicates", async () => {
    serve({ first: { items: [run("r2", "running", at(20)), run("r1", "running", at(10))], since: "s1" } })
    await mount()

    runsSince.mockResolvedValueOnce({ items: [run("r3", "running", at(30)), run("r1", "succeeded", at(10))], since: "s2" })
    await poll()
    runsSince.mockResolvedValueOnce({ items: [run("r3", "succeeded", at(30))], since: "s3" })
    await poll()

    expect(runsSince.mock.calls.map(([since]) => since)).toEqual(["s1", "s2"])
    expect(runs).toHaveBeenCalledTimes(2)
    expect(listed()).toEqual([["r3", "succeeded"], ["r2", "running"], ["r1", "succeeded"]])
  })

  it("loads the next older page on request, until there is none", async () => {
    serve({
      first: { items: [run("r4", "succeeded", at(40)), run("r3", "succeeded", at(30))], next: "c1", since: "s1" },
      c1: { items: [run("r2", "succeeded", at(20)), run("r1", "succeeded", at(10))], since: "s1" },
    })
    await mount()
    expect(seen.more).toBe(true)

    await act(async () => seen.loadMore())

    expect(runs).toHaveBeenLastCalledWith({ cursor: "c1" })
    expect(seen.runs.map(r => r.id)).toEqual(["r4", "r3", "r2", "r1"])
    expect(seen.more).toBe(false)
  })

  it("reads a Run no page has reached when asked to", async () => {
    serve({ first: { items: [run("r2", "running", at(20))], next: "c1", since: "s1" }, c1: { items: [run("r1", "failed", at(10))], since: "s1" } })
    await mount()

    await act(async () => seen.include("r1"))

    expect(runs).toHaveBeenLastCalledWith({ run: "r1", limit: 2 })
    expect(seen.runs.map(r => r.id)).toEqual(["r2", "r1"])
  })

  it("says whether reading a Run worked", async () => {
    serve({ first: { items: [run("r2", "running", at(20))], since: "s1" } })
    await mount()

    runs.mockResolvedValueOnce({ items: [run("r1", "failed", at(10))], since: "s1" })
    let read: boolean | undefined
    await act(async () => { read = await seen.include("r1") })
    expect(read).toBe(true)

    runs.mockRejectedValueOnce(new Error("down"))
    await act(async () => { read = await seen.include("r0") })
    expect(read).toBe(false)
  })

  it("pages through one Flow's Runs beside the main list", async () => {
    serve({ first: { items: [run("r9", "running", at(50))], next: "c1", since: "s1" } })
    await mount()

    runs.mockResolvedValueOnce({ items: [run("r5", "failed", at(20))], next: "f1", since: "s1" })
    await act(async () => seen.loadFlow({ flow: "f" }))
    expect(runs).toHaveBeenLastCalledWith({ flow: "f", limit: 200 })
    expect(seen.flowPages).toEqual({ f: true })

    runs.mockResolvedValueOnce({ items: [run("r4", "failed", at(10))], since: "s1" })
    await act(async () => seen.loadFlow({ flow: "f" }))
    expect(runs).toHaveBeenLastCalledWith({ flow: "f", limit: 200, cursor: "f1" })
    expect(seen.runs.map(r => r.id)).toEqual(["r9", "r5", "r4"])
    expect(seen).toMatchObject({ flowPages: { f: false }, more: true, loadingMore: false })

    // The last page was read, so there is nothing to ask for.
    const reads = runs.mock.calls.length
    await act(async () => seen.loadFlow({ flow: "f" }))
    expect(runs).toHaveBeenCalledTimes(reads)
  })

  it("starts one Flow's Runs again when the list is read afresh while a later page of them is on its way", async () => {
    serve({ first: { items: [run("r9", "running", at(50))], since: "s1" } })
    await mount()
    runs.mockResolvedValueOnce({ items: [run("r5", "failed", at(20))], next: "f1", since: "s1" })
    await act(async () => seen.loadFlow({ flow: "f" }))

    let late = (_: RunsPage) => {}
    runs.mockReturnValueOnce(new Promise(resolve => { late = resolve }))
    await act(async () => seen.loadFlow({ flow: "f" }))
    runsSince.mockResolvedValueOnce({ items: [], since: "s2", reset: true })
    await poll()
    await act(async () => late({ items: [run("r4", "failed", at(10))], since: "s1" }))

    expect(seen.flowPages).toEqual({})
    expect(seen.runs.map(r => r.id)).toEqual(["r9"])
  })

  it("polls at once when asked to, without waiting for the next poll", async () => {
    serve({ first: { items: [run("r1")], since: "s1" } })
    await mount()

    runsSince.mockResolvedValueOnce({ items: [run("r1", "stopped")], since: "s2" })
    await act(async () => seen.refresh())

    expect(runsSince).toHaveBeenCalledTimes(1)
    expect(seen.runs[0]!.status).toBe("stopped")
  })

  it("reads the list afresh when the server says too much changed to send", async () => {
    serve({ first: { items: [run("r1")], since: "s1" } })
    await mount()

    serve({ first: { items: [run("r2", "running", at(30)), run("r1", "succeeded")], since: "s9" } })
    runsSince.mockResolvedValueOnce({ items: [], since: "s8", reset: true })
    await poll()
    await poll()

    expect(listed()).toEqual([["r2", "running"], ["r1", "succeeded"]])
    expect(runsSince).toHaveBeenLastCalledWith("s9")
  })

  it("keeps the same list, so nothing given it renders again, when a poll changes nothing", async () => {
    serve({ first: { items: [run("r1")], since: "s1" } })
    await mount()
    const first = seen.runs
    const before = renders
    runsSince.mockResolvedValue({ items: [run("r1")], since: "s1" })
    await poll()
    await poll()

    expect(seen.runs).toBe(first)
    expect(renders).toBe(before)
  })

  it("keeps the last good list while a poll fails, and clears the error when one works again", async () => {
    serve({ first: { items: [run("r1")], since: "s1" } })
    await mount()

    runsSince.mockRejectedValueOnce(new Error("/api/runs: 500"))
    await poll()
    expect(seen).toMatchObject({ runs: [run("r1")], loading: false, error: "/api/runs: 500" })

    runsSince.mockResolvedValueOnce({ items: [run("r1", "succeeded")], since: "s2" })
    await poll()
    expect(seen.error).toBeUndefined()
    expect(listed()).toEqual([["r1", "succeeded"]])
  })

  it("stops loading with an error when the first read fails", async () => {
    runs.mockRejectedValue(new Error("down"))
    await mount()

    expect(seen).toMatchObject({ runs: [], loading: false, error: "down" })
  })

  it("polls once for the whole page, however many components read the Runs", async () => {
    serve({ first: { items: [run("r1")], since: "s1" } })
    await mount(3)
    await poll()

    // The first read is the newest page and the Runs still going; each poll after it is one request.
    expect(runs).toHaveBeenCalledTimes(2)
    expect(runsSince).toHaveBeenCalledTimes(1)
    expect(seen.runs).toEqual([run("r1")])
  })

  it("stops polling on unmount", async () => {
    serve({ first: { items: [run("r1")], since: "s1" } })
    await mount()
    unmount()
    unmount = () => {}
    await vi.advanceTimersByTimeAsync(9000)

    expect(runsSince).not.toHaveBeenCalled()
  })
})
