// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { FlowSummary } from "../lib/api.ts"
import type { RunSummary } from "../lib/runLog.ts"
import type { LogEntry } from "../lib/logs.ts"
import type { RunsFilter } from "../lib/route.ts"
import { RunsPage } from "./RunsPage.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const runs = vi.fn<() => Promise<RunSummary[]>>()
const asked = vi.fn()
const flows = vi.fn<() => Promise<FlowSummary[]>>()
// Every read of the Runs, a page, the Runs still going or a poll, answers the list the test gives.
vi.mock("../lib/api.ts", () => {
  const listed = async (query?: unknown) => {
    asked(query)

    return { items: await runs(), since: "s" }
  }

  return { api: { runs: listed, runsSince: listed, flows: () => flows(), limits: () => new Promise(() => {}) } }
})

const mounted: string[] = []
let detailLogs: unknown
vi.mock("../components/RunDetail.tsx", async () => {
  const { useEffect } = await import("react")

  return {
    RunDetail: ({ run, logs }: { run: RunSummary; logs?: unknown }) => {
      useEffect(() => { mounted.push(run.id) }, [])
      detailLogs = logs

      return <div data-testid="canvas">{run.id} {run.status}</div>
    },
  }
})

vi.mock("../components/RunCompare.tsx", () => ({
  RunCompare: ({ ids }: { ids: [string, string] }) => <div data-testid="compare">{ids.join(" vs ")}</div>,
}))

const run = (id: string, status: string, startedAt: string): RunSummary => ({ id, flowId: "ticket", flowVersion: 2, status, startedAt })
const list = [run("r1", "running", "2026-12-17T09:50:00Z"), run("r2", "succeeded", "2026-12-17T09:00:00Z")]

let host: HTMLDivElement
let unmount = () => {}
const onSelect = vi.fn()
const onCompare = vi.fn()
const onFilter = vi.fn()

// Every Run's Logs, as /api/logs answers them: two Runs and a watcher line.
const logs: LogEntry[] = [
  { kind: "run", at: 3, run: { id: "r1", flowId: "ticket", status: "running", startedAt: "2026-12-17T09:50:00Z", costUsd: 0, quiet: false }, nodes: [{ nodeId: "triage", label: "Triage", type: "agent", state: "running", costUsd: 0, attempts: 1 }] },
  { kind: "watcher", at: 2, line: { at: 2, level: "warn", kind: "queue-skip", flowId: "ticket", message: "ticket: queue skipped PROJ-44" } },
  { kind: "run", at: 1, run: { id: "r2", flowId: "ticket", status: "succeeded", startedAt: "2026-12-17T09:00:00Z", costUsd: 1, quiet: false }, nodes: [] },
]
const logsAsked: string[] = []
class Socket {
  close() {}
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-17T10:00:00Z"))
  runs.mockReset().mockResolvedValue(list)
  asked.mockReset()
  flows.mockReset().mockResolvedValue([{ id: "ticket", name: "Ticket to PR", ok: true, enabled: true }])
  onSelect.mockReset()
  onCompare.mockReset()
  onFilter.mockReset()
  logsAsked.length = 0
  vi.stubGlobal("WebSocket", Socket)
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    logsAsked.push(url)
    return new Response(JSON.stringify({ items: logs }))
  }))
  mounted.length = 0
})
afterEach(() => {
  unmount()
  unmount = () => {}
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

let rerender: (runId?: string) => Promise<void>
async function mount(runId?: string, compare?: [string, string], filter?: RunsFilter) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove() }
  rerender = id => act(async () => root.render(<RunsPage runId={id} compare={compare} filter={filter} onSelect={onSelect} onFilter={onFilter} onCompare={onCompare} nav={<nav>tabs</nav>} />))
  await rerender(runId)
}

const canvas = () => host.querySelector("[data-testid=canvas]")
const allLogs = () => host.querySelector("[data-all-logs]")
const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(3000) })

describe("RunsPage", () => {
  it("has the brand and the tabs in its header", async () => {
    await mount()
    const header = host.querySelector("header.navbar")!

    expect(header.textContent).toBe("fl0tabs")
  })

  it("lists the Runs under their Flow's name and, with none picked, shows every Run's Logs and the watcher's lines", async () => {
    await mount()

    expect(host.querySelector("aside")!.textContent).toContain("Ticket to PR")
    expect(canvas()).toBeNull()
    expect([...allLogs()!.querySelectorAll("[data-entry]")].map(e => e.getAttribute("data-entry"))).toEqual(["run:r1", "watcher", "run:r2"])
    expect(allLogs()!.textContent).toContain("queue skipped PROJ-44")
    for (const label of ["Flow", "Run", "Level", "Node type"]) expect(allLogs()!.querySelector(`select[aria-label="${label}"]`)).not.toBeNull()
    expect(allLogs()!.querySelector('input[aria-label="Search"]')).not.toBeNull()
    expect(allLogs()!.querySelector('button[aria-label="Live"]')).not.toBeNull()
  })

  it("reads the Logs for the filters in the URL, the Flow one shared with the list", async () => {
    await mount(undefined, undefined, { flow: "ticket", level: "fail", q: "PROJ" })

    expect(logsAsked.find(u => u.startsWith("/api/logs"))).toBe("/api/logs?flow=ticket&level=fail&q=PROJ")
  })

  it("puts a changed Logs filter in the Runs filter, keeping the list's ending and period", async () => {
    await mount(undefined, undefined, { flow: "ticket", ending: "budget spent", days: "7" })
    const level = allLogs()!.querySelector<HTMLSelectElement>('select[aria-label="Level"]')!
    await act(async () => {
      level.value = "warn"
      level.dispatchEvent(new Event("change", { bubbles: true }))
    })

    expect(onFilter).toHaveBeenLastCalledWith({ flow: "ticket", ending: "budget spent", days: "7", level: "warn" })
  })

  it("keeps the Logs' own filters when the list's Flow changes", async () => {
    await mount(undefined, undefined, { flow: "ticket", level: "fail", q: "PROJ" })
    const pick = host.querySelector<HTMLSelectElement>('aside select')!
    await act(async () => {
      pick.value = ""
      pick.dispatchEvent(new Event("change", { bubbles: true }))
    })

    expect(onFilter).toHaveBeenLastCalledWith({ level: "fail", q: "PROJ" })
  })

  it("narrows to a Run picked in the Logs' Run picker", async () => {
    await mount()
    const pick = allLogs()!.querySelector<HTMLSelectElement>('select[aria-label="Run"]')!
    await act(async () => {
      pick.value = "r2"
      pick.dispatchEvent(new Event("change", { bubbles: true }))
    })

    expect(onSelect).toHaveBeenCalledWith("r2")
  })

  it("shows the Run in the URL on its canvas, selected in the list", async () => {
    await mount("r2")

    expect(canvas()!.textContent).toBe("r2 succeeded")
    expect(host.querySelectorAll("[aria-current]")).toHaveLength(1)
    expect(allLogs()).toBeNull()
  })

  it("says the Run in the URL wasn't found, rather than showing every Run's Logs", async () => {
    await mount("gone")

    expect(canvas()).toBeNull()
    expect(allLogs()).toBeNull()
    expect(host.textContent).toContain("Run gone not found")
  })

  it("waits while it reads the Run in the URL on its own", async () => {
    runs.mockResolvedValueOnce(list).mockResolvedValueOnce(list).mockReturnValue(new Promise(() => {}))
    await mount("gone")

    expect(allLogs()).toBeNull()
    expect(host.textContent).not.toContain("not found")
    expect(host.querySelector("main section .loading")).not.toBeNull()
  })

  it("opens the one Run a shortened id in the URL starts, as old Logs links had", async () => {
    runs.mockResolvedValue([...list, run("a1b2c3d4e5", "failed", "2026-12-17T08:00:00Z")])
    await mount("a1b2c3")

    expect(canvas()!.textContent).toBe("a1b2c3d4e5 failed")
  })

  it("says so when a shortened id starts more than one Run", async () => {
    await mount("r")

    expect(canvas()).toBeNull()
    expect(host.textContent).toContain("r matches more than one Run")
  })

  it("gives the picked Run's Logs the filters in the URL", async () => {
    await mount("r2", undefined, { flow: "ticket", ending: "budget spent", level: "fail", q: "x", node: "build" })

    expect(detailLogs).toEqual({ level: "fail", q: "x", node: "build" })
  })

  it("drops an old link's Level, search and Node from the URL once the Run's Logs start on them, so the next Run picked doesn't", async () => {
    await mount("r2", undefined, { flow: "ticket", ending: "budget spent", level: "fail", q: "x", node: "build" })

    expect(onFilter).toHaveBeenCalledTimes(1)
    expect(onFilter).toHaveBeenLastCalledWith({ flow: "ticket", ending: "budget spent" })
  })

  it("leaves the URL alone when a picked Run has no Logs filters to start on", async () => {
    await mount("r2", undefined, { flow: "ticket" })

    expect(onFilter).not.toHaveBeenCalled()
  })

  it("asks the server before taking a shortened id for the one Run the list holds that starts with it", async () => {
    const older = run("a1b2c3ff", "failed", "2026-12-16T08:00:00Z")
    const held = [...list, run("a1b2c3d4e5", "failed", "2026-12-17T08:00:00Z")]
    runs.mockResolvedValueOnce(held).mockResolvedValueOnce(held).mockResolvedValue([...held, older])
    await mount("a1b2c3")

    expect(asked).toHaveBeenCalledWith({ run: "a1b2c3", limit: 2 })
    expect(canvas()).toBeNull()
    expect(host.textContent).toContain("a1b2c3 matches more than one Run")
  })

  it("waits for the list before saying a Run is missing", async () => {
    runs.mockReturnValue(new Promise(() => {}))
    await mount("r1")

    expect(allLogs()).toBeNull()
    expect(host.querySelector(".loading")).not.toBeNull()
  })

  it("answers a click on a row with the Run's id", async () => {
    await mount()
    const row = [...host.querySelectorAll("aside button")].at(-1)!
    act(() => row.dispatchEvent(new MouseEvent("click", { bubbles: true })))

    expect(onSelect).toHaveBeenCalledWith("r2")
  })

  it("starts a fresh canvas for another Run, and keeps it through polls", async () => {
    await mount("r1")
    await poll()
    runs.mockResolvedValue([{ ...list[0]!, status: "waiting" }, list[1]!])
    await poll()
    expect(canvas()!.textContent).toBe("r1 waiting")
    expect(mounted).toEqual(["r1"])

    await rerender("r2")
    expect(mounted).toEqual(["r1", "r2"])
  })

  it("shows why the Runs can't be read, over the last list it had", async () => {
    await mount("r1")
    runs.mockRejectedValue(new Error("/api/runs: 500"))
    await poll()

    expect(host.querySelector("[role=alert]")!.textContent).toContain("/api/runs: 500")
    expect(canvas()).not.toBeNull()
  })

  it("falls back to Flow ids when the Flows can't be read", async () => {
    flows.mockRejectedValue(new Error("down"))
    await mount()

    expect(host.querySelector("aside")!.textContent).toContain("ticket")
  })

  it("compares two ticked Runs, the oldest tick giving way to a third", async () => {
    const third = run("r3", "failed", "2026-12-17T08:00:00Z")
    runs.mockResolvedValue([...list, third])
    await mount()
    const compare = () => [...host.querySelectorAll("button")].find(b => b.textContent?.includes("Compare"))!
    const tick = (id: string) => act(() => host.querySelector(`input[data-tick="${id}"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true })))

    expect(compare()).toBeUndefined()
    await tick("r2")
    expect(compare().disabled).toBe(true)
    await tick("r1")
    await tick("r3")
    act(() => compare().click())

    expect(onCompare).toHaveBeenCalledWith(["r1", "r3"])
    expect(onSelect).not.toHaveBeenCalled()
  })

  it("won't compare Runs of two different Flows, and says why", async () => {
    runs.mockResolvedValue([...list, { ...run("r9", "succeeded", "2026-12-17T07:00:00Z"), flowId: "review" }])
    await mount()
    const compare = () => [...host.querySelectorAll("button")].find(b => b.textContent?.includes("Compare"))!
    const tick = (id: string) => act(() => host.querySelector(`input[data-tick="${id}"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true })))

    await tick("r2")
    await tick("r9")
    expect(compare().disabled).toBe(true)
    expect(host.querySelector("[data-different-flows]")?.getAttribute("title")).toContain("same Flow")
  })

  it("reads the Runs of the Flow it is filtered to, once, as they may lie past the pages read", async () => {
    await mount(undefined, undefined, { flow: "ticket" })
    await poll()

    expect(asked.mock.calls.filter(([q]) => q?.flow)).toEqual([[{ flow: "ticket", limit: 200 }]])
  })

  it("reads only Runs that didn't succeed for an ending", async () => {
    await mount(undefined, undefined, { flow: "ticket", ending: "budget spent" })

    expect(asked).toHaveBeenCalledWith({ flow: "ticket", status: ["failed", "stuck", "stopped"], limit: 200 })
  })

  it("shows the compare view for two Runs in the URL", async () => {
    await mount(undefined, ["r1", "r2"])

    expect(host.querySelector("[data-testid=compare]")?.textContent).toBe("r1 vs r2")
    expect(host.querySelector("aside[aria-label=Runs]")).toBeNull()
  })
})
