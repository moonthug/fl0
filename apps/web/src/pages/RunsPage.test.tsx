// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { FlowSummary } from "../lib/api.ts"
import type { RunSummary } from "../lib/runLog.ts"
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
vi.mock("../components/RunDetail.tsx", async () => {
  const { useEffect } = await import("react")

  return {
    RunDetail: ({ run }: { run: RunSummary }) => {
      useEffect(() => { mounted.push(run.id) }, [])

      return <div data-testid="canvas">{run.id} {run.status}</div>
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

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-17T10:00:00Z"))
  runs.mockReset().mockResolvedValue(list)
  asked.mockReset()
  flows.mockReset().mockResolvedValue([{ id: "ticket", name: "Ticket to PR", ok: true, enabled: true }])
  onSelect.mockReset()
  onCompare.mockReset()
  mounted.length = 0
})
afterEach(() => {
  unmount()
  unmount = () => {}
  vi.useRealTimers()
})

let rerender: (runId?: string) => Promise<void>
async function mount(runId?: string, compare?: [string, string], filter?: RunsFilter) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove() }
  rerender = id => act(async () => root.render(<RunsPage runId={id} compare={compare} filter={filter} onSelect={onSelect} onCompare={onCompare} nav={<nav>tabs</nav>} />))
  await rerender(runId)
}

const canvas = () => host.querySelector("[data-testid=canvas]")
const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(3000) })

describe("RunsPage", () => {
  it("has the brand and the tabs in its header", async () => {
    await mount()
    const header = host.querySelector("header.navbar")!

    expect(header.textContent).toBe("fl0tabs")
  })

  it("lists the Runs under their Flow's name and asks for one to be picked", async () => {
    await mount()

    expect(host.querySelector("aside")!.textContent).toContain("Ticket to PR")
    expect(host.querySelector("main")!.textContent).toContain("Pick a Run")
    expect(canvas()).toBeNull()
  })

  it("shows the Run in the URL on its canvas, selected in the list", async () => {
    await mount("r2")

    expect(canvas()!.textContent).toBe("r2 succeeded")
    expect(host.querySelectorAll("[aria-current]")).toHaveLength(1)
    expect(host.textContent).not.toContain("Pick a Run")
  })

  it("asks for a Run to be picked when the one in the URL is not in the list", async () => {
    await mount("gone")

    expect(canvas()).toBeNull()
    expect(host.textContent).toContain("Pick a Run")
  })

  it("waits for the list before saying a Run is missing", async () => {
    runs.mockReturnValue(new Promise(() => {}))
    await mount("r1")

    expect(host.textContent).not.toContain("Pick a Run")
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
