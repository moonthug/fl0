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
    RunDetail: ({ run, logs, onLogs, onClose }: { run: RunSummary; logs?: unknown; onLogs?(logs: { level?: string; q?: string; nodeType?: string }): void; onClose?(): void }) => {
      useEffect(() => { mounted.push(run.id) }, [])
      detailLogs = logs

      return (
        <div data-testid="canvas">
          {run.id} {run.status}
          {onClose && <button type="button" data-close onClick={onClose} />}
          {onLogs && <button type="button" data-warn onClick={() => onLogs({ level: "warn", q: "red", nodeType: "script" })} />}
        </div>
      )
    },
  }
})

vi.mock("../components/RunCompare.tsx", () => ({
  RunCompare: ({ ids, tab, onClose }: { ids: [string, string]; tab?: string; onClose(): void }) => (
    <div data-testid="compare" data-tab={tab}>{ids.join(" vs ")}<button type="button" onClick={onClose}>end compare</button></div>
  ),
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

    expect(header.firstElementChild?.getAttribute("aria-label")).toBe("fl0")
    expect(header.textContent).toBe("tabs")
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

  it("keeps an old link's Level, search and Node in the URL once the Run shows, so a reload shows the same", async () => {
    await mount("r2", undefined, { flow: "ticket", ending: "budget spent", level: "fail", q: "x", node: "build" })
    await poll()

    expect(canvas()).not.toBeNull()
    expect(detailLogs).toEqual({ level: "fail", q: "x", node: "build" })
    expect(onFilter).not.toHaveBeenCalled()
  })

  it("gives the picked Run's Logs the Node type in the URL, as an old Logs link with a Run and one has", async () => {
    await mount("r2", undefined, { nodeType: "script" })

    expect(detailLogs).toEqual({ nodeType: "script" })
  })

  it("puts the picked Run's own Level, search and Node type in the URL, keeping the rest", async () => {
    await mount("r2", undefined, { flow: "ticket", ending: "budget spent", nodeType: "agent", node: "build" })
    act(() => host.querySelector<HTMLButtonElement>("[data-warn]")!.click())

    expect(onFilter).toHaveBeenLastCalledWith({ flow: "ticket", ending: "budget spent", node: "build", level: "warn", q: "red", nodeType: "script" })
  })

  it("goes back from a picked Run to every Run's Logs, their filters kept", async () => {
    const filter: RunsFilter = { flow: "ticket", level: "warn" }
    await mount("r2", undefined, filter)
    act(() => host.querySelector<HTMLButtonElement>("[data-close]")!.click())
    expect(onSelect).toHaveBeenLastCalledWith(undefined)
    expect(onFilter).not.toHaveBeenCalled()

    await rerender(undefined)
    expect(canvas()).toBeNull()
    expect(allLogs()).not.toBeNull()
    expect(logsAsked.at(-1)).toContain("level=warn")
    expect(logsAsked.at(-1)).toContain("flow=ticket")
  })

  it("keeps every Run's Logs' Level and search when a Run is picked from the list, the Run picker or a link", async () => {
    await mount(undefined, undefined, { level: "warn", q: "PROJ" })
    act(() => [...host.querySelectorAll("aside button[data-run]")].at(-1)!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
    const pick = allLogs()!.querySelector<HTMLSelectElement>('select[aria-label="Run"]')!
    await act(async () => {
      pick.value = "r2"
      pick.dispatchEvent(new Event("change", { bubbles: true }))
    })
    act(() => allLogs()!.querySelector<HTMLAnchorElement>("a[href^='#/runs/']")?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })))
    expect(onSelect).toHaveBeenCalledWith("r2")

    await rerender("r2")
    await poll()
    act(() => host.querySelector<HTMLButtonElement>("[data-close]")!.click())
    await rerender(undefined)

    expect(onFilter).not.toHaveBeenCalled()
    expect(logsAsked.at(-1)).toContain("level=warn")
  })

  it("doesn't say a Run is missing when it couldn't ask the server, and asks again once it can", async () => {
    runs.mockResolvedValueOnce(list).mockResolvedValueOnce(list).mockRejectedValueOnce(new Error("down")).mockResolvedValue(list)
    await mount("gone")

    expect(host.textContent).not.toContain("not found")
    expect(host.querySelector("main section .loading")).not.toBeNull()

    await poll()
    await poll()
    expect(asked.mock.calls.filter(([q]) => (q as { run?: string } | undefined)?.run === "gone")).toHaveLength(2)
    expect(host.textContent).toContain("Run gone not found")
  })

  it("doesn't take a shortened id for the one Run the list holds when it couldn't ask the server", async () => {
    const held = [...list, run("a1b2c3d4e5", "failed", "2026-12-17T08:00:00Z")]
    runs.mockResolvedValueOnce(held).mockResolvedValueOnce(held).mockRejectedValueOnce(new Error("down")).mockReturnValue(new Promise(() => {}))
    await mount("a1b2c3")

    expect(canvas()).toBeNull()
    expect(host.querySelector("main section .loading")).not.toBeNull()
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
    const row = [...host.querySelectorAll("aside button[data-run]")].at(-1)!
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
    await act(() => host.querySelector<HTMLElement>('[aria-label="Pick Runs to compare"]')!.click())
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
    await act(() => host.querySelector<HTMLElement>('[aria-label="Pick Runs to compare"]')!.click())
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

  it("asks the server for the Runs searched and filtered for, as they may lie past the pages read", async () => {
    await mount(undefined, undefined, { find: "proj-4", status: ["running", "failed"], days: "7", level: "fail" })

    expect(asked).toHaveBeenCalledWith({ status: ["running", "waiting", "failed"], q: "proj-4", days: "7", limit: 200 })
    expect(logsAsked.find(u => u.startsWith("/api/logs"))).toBe("/api/logs?level=fail")
  })

  it("reads only Runs that didn't succeed for an ending", async () => {
    await mount(undefined, undefined, { flow: "ticket", ending: "budget spent" })

    expect(asked).toHaveBeenCalledWith({ flow: "ticket", status: ["failed", "stuck", "stopped"], limit: 200 })
  })

  it("shows the compare view for two Runs in the URL beside the list, labelling them A and B", async () => {
    await mount(undefined, ["r2", "r1"])

    expect(host.querySelector("[data-testid=compare]")?.textContent).toContain("r2 vs r1")
    expect(host.querySelector("aside[aria-label=Runs]")).not.toBeNull()
    expect(host.querySelector("[data-tick-label=r2]")!.textContent).toBe("A")
    expect(host.querySelector("[data-tick-label=r1]")!.textContent).toBe("B")
    expect(canvas()).toBeNull()
  })

  it("ends a compare through onCompare", async () => {
    await mount(undefined, ["r1", "r2"])
    const end = [...host.querySelectorAll("button")].find(b => b.textContent === "end compare")!
    act(() => end.click())

    expect(onCompare).toHaveBeenCalledWith(undefined)
  })
})
