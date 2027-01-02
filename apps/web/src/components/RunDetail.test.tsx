// @vitest-environment happy-dom
import type { ApexOptions } from "apexcharts"
import { act, useState } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Flow } from "@fl0/graph"
import type { LimitChange, LimitsInForce, RunFlow, SetLimitsResult } from "../lib/api.ts"
import type { Attempt } from "../lib/attempts.ts"
import { emptyFlow } from "../lib/draft.ts"
import type { LogPage, NodeLine } from "../lib/logs.ts"
import type { RunSummary } from "../lib/runLog.ts"
import type { LogsFilter, RunTab } from "../lib/route.ts"
import { emptyOverlay } from "../lib/runOverlay.ts"
import { RunDetail } from "./RunDetail.tsx"
import { RunLogsTab } from "./RunLogsTab.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const runFlow = vi.fn<(id: string) => Promise<RunFlow>>()
const limits = vi.fn<(id: string) => Promise<LimitsInForce>>()
const answer = vi.fn()
const retryInfo = vi.fn<() => Record<string, unknown>>(() => ({ retryable: true, from: "build" }))
const setLimits = vi.fn<(id: string, change: LimitChange) => Promise<SetLimitsResult>>()
vi.mock("../lib/api.ts", () => ({
  api: {
    runFlow: (id: string) => runFlow(id),
    catalog: () => new Promise(() => {}),
    retryInfo: () => Promise.resolve(retryInfo()),
    run: () => new Promise(() => {}),
    limits: (id: string) => limits(id),
    answer: (...args: unknown[]) => answer(...args),
    setLimits: (id: string, change: LimitChange) => setLimits(id, change),
  },
  socketUrl: (id: string) => `ws://test/ws/runs/${id}`,
}))

const logs = vi.fn<(filter?: LogsFilter) => Promise<LogPage>>()
vi.mock("../lib/logs.ts", async importOriginal => ({ ...(await importOriginal<typeof import("../lib/logs.ts")>()), fetchLogs: (filter: LogsFilter) => logs(filter) }))

const attemptsOf = vi.fn<(runId: string, nodeId: string) => Promise<Attempt[]>>()
vi.mock("../lib/attempts.ts", async importOriginal => ({ ...(await importOriginal<typeof import("../lib/attempts.ts")>()), fetchAttempts: (runId: string, nodeId: string) => attemptsOf(runId, nodeId) }))
const ran = (n: number, kind: Attempt["outcome"]["kind"], text: string): Attempt => ({ attempt: n, startedAt: "2026-12-17T10:00:00.000Z", log: { entries: [{ kind: "output", stream: "stdout", text, at: "2026-12-17T10:00:01.000Z" }] }, outcome: { kind } })
beforeEach(() => { attemptsOf.mockImplementation(async (_, nodeId) => (nodeId === "build" ? [ran(1, "failed", "tests red")] : nodeId === "plan" ? [ran(1, "finished", "planned")] : [])) })

const timelineDrawn = vi.fn<(options: ApexOptions) => void>()
vi.mock("./Chart.tsx", () => ({ Chart: ({ options }: { options: ApexOptions }) => { timelineDrawn(options); return null } }))

const canvasProps = vi.fn()
vi.mock("./RunCanvas.tsx", () => ({
  RunCanvas: (props: { run: RunSummary; onPickNode?: (id: string) => void; overlay?: unknown; loaded?: unknown }) => {
    canvasProps(props)

    return (
      <div data-testid="canvas">
        {props.run.id}
        <button type="button" onClick={() => props.onPickNode?.("build")}>pick build</button>
        <button type="button" onClick={() => props.onPickNode?.("ask")}>pick ask</button>
      </div>
    )
  },
}))

class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onopen?: () => void
  onclose?: () => void
  constructor(readonly url: string) { FakeSocket.all.push(this) }
  close() {}
  send(e: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify({ runId: "r1", seq: 0, at: "2026-12-17T10:00:00.000Z", ...e }) }) }
}

const flow: Flow = {
  ...emptyFlow(),
  id: "f",
  name: "Ticket to PR",
  nodes: [
    { id: "plan", type: "script", label: "Plan it", cmd: ["true"], x: 0, y: 0 },
    { id: "build", type: "script", label: "Build it", cmd: ["true"], x: 300, y: 0 },
    { id: "ask", type: "human", label: "Ask", question: "Ship it?", x: 600, y: 0 },
  ] as Flow["nodes"],
  edges: [],
}

const line = (nodeId: string, state: NodeLine["state"], reason?: string): NodeLine => ({ nodeId, label: nodeId, type: "script", state, costUsd: 0.1, attempts: 1, ...(reason && { reason }) })
const page = (status: string, nodes: NodeLine[]): LogPage => ({
  items: [{ kind: "run", at: 1, run: { id: "r1", flowId: "f", status, startedAt: "2026-12-17T10:00:00.000Z", costUsd: 0.2, quiet: false }, nodes }],
})

const run: RunSummary = { id: "r1", flowId: "f", flowVersion: 3, status: "failed", startedAt: "2026-12-17T10:00:00.000Z", subject: "FL0-35 Live run overlay" }

let host: HTMLDivElement
let unmount = () => {}
const onTab = vi.fn()
const onNode = vi.fn()
// Sets the URL's Node from outside, as a link or the browser's back would, without remounting.
let urlNode: (id: string | undefined) => void = () => {}
const scrolled = vi.fn()
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] })
  vi.stubGlobal("WebSocket", FakeSocket)
  FakeSocket.all = []
  runFlow.mockReset().mockResolvedValue({ flow, exact: true } as RunFlow)
  limits.mockReset().mockReturnValue(new Promise(() => {}))
  logs.mockReset().mockResolvedValue(page("failed", [line("plan", "finished"), line("build", "failed", "tests red")]))
  answer.mockReset()
  canvasProps.mockReset()
  setLimits.mockReset()
  onTab.mockReset()
  onNode.mockReset()
  scrolled.mockReset()
  Element.prototype.scrollIntoView = scrolled
})
afterEach(() => {
  unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// Renders the same Run again with other Logs filters, as following another link to it does.
let relink: (logs?: Omit<LogsFilter, "flow" | "run">) => Promise<void>
async function mount(tab?: RunTab, props: Partial<RunSummary> = {}, logsFilter?: Omit<LogsFilter, "flow" | "run">, more: Partial<Parameters<typeof RunDetail>[0]> = {}) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  // Holds the tab as the URL would, so switching tabs re-renders.
  function Page({ logs }: { logs?: Omit<LogsFilter, "flow" | "run"> }) {
    const [shown, setShown] = useState(tab)
    // The URL's Node: a link sets it, and so does opening a row.
    const [open, setOpen] = useState(logs?.node)
    const [linked, setLinked] = useState(logs)
    if (linked !== logs) {
      setLinked(logs)
      setOpen(logs?.node)
    }
    urlNode = setOpen

    return <RunDetail run={{ ...run, ...props }} tab={shown} onTab={next => { onTab(next); setShown(next) }} logs={{ ...logs, node: open }} onNode={(id, at) => { onNode(id, ...(at ? [at] : [])); setOpen(id); setShown(undefined) }} flowName="Ticket to PR" {...more} />
  }
  relink = next => act(async () => root.render(<Page logs={next} />))
  await relink(logsFilter)
  unmount = () => { act(() => root.unmount()); host.remove() }
}

const runSocket = () => FakeSocket.all.find(s => s.url.includes("/ws/runs/"))!
const logsSocket = () => FakeSocket.all.findLast(s => s.url.includes("/ws/logs"))!
const expanded = (id: string) => row(id)!.querySelector("button[aria-expanded]")!.getAttribute("aria-expanded")
// A frame to render them, then a quiet one, so each batch reads as caught up; one act each, as a browser renders each frame.
const send = (...events: Record<string, unknown>[]) => {
  act(() => {
    for (const e of events) runSocket().send(e)
    vi.advanceTimersByTime(20)
  })
  act(() => { vi.advanceTimersByTime(20) })
}
const tabNamed = (name: string) => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.startsWith(name))!
const row = (id: string) => host.querySelector<HTMLElement>(`li[data-node="${id}"]`)
const failedRun = () => send({ kind: "run.started" }, { kind: "node.started", nodeId: "plan" }, { kind: "node.finished", nodeId: "plan", costUsd: 0.1 }, { kind: "node.started", nodeId: "build" }, { kind: "node.failed", nodeId: "build", error: "tests red" }, { kind: "run.finished", status: "failed" })

describe("RunDetail", () => {
  it("shows no What went wrong on a Run that succeeded", async () => {
    await mount(undefined, { status: "succeeded" })
    send({ kind: "run.started" }, { kind: "run.finished", status: "succeeded" })
    await act(async () => {})
    expect(host.querySelector('section[aria-label="What went wrong"]')).toBeNull()
  })

  it("opens a Run stopped on its budget on What went wrong, sending Add to the budget", async () => {
    retryInfo.mockReturnValueOnce({ retryable: false, needs: "budget", from: "build", cause: "budget" })
    await mount(undefined, { status: "stopped" })
    send({ kind: "run.started" }, { kind: "node.started", nodeId: "build" }, { kind: "run.finished", status: "stopped", reason: "budget spent" })
    await act(async () => {})
    const panel = host.querySelector('section[aria-label="What went wrong"]')
    expect(panel?.textContent).toContain("Budget spent")
  })

  it("opens a failed Run on What went wrong, above its Logs", async () => {
    await mount()
    const panel = host.querySelector('section[aria-label="What went wrong"]')
    expect(panel?.textContent).toContain("Failed")
    expect(panel?.textContent).toContain("Build")
  })

  it("opens on the Logs tab, with the Run's Node rows", async () => {
    await mount()
    expect(tabNamed("Logs").getAttribute("aria-selected")).toBe("true")
    expect(tabNamed("Flow").getAttribute("aria-selected")).toBe("false")
    expect(row("plan")).not.toBeNull()
    expect(row("build")?.textContent).toContain("tests red")
    expect(host.querySelector("[data-testid=canvas]")).toBeNull()
  })

  it("starts the Logs tab on the filters and the Node the URL gives, as an old Logs link does", async () => {
    logs.mockResolvedValue(page("succeeded", [line("plan", "finished"), line("build", "finished")]))
    await mount(undefined, {}, { level: "fail", q: "tests", node: "plan" })
    await act(async () => {})

    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Level"]')!.value).toBe("fail")
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Search"]')!.value).toBe("tests")
    expect(expanded("plan")).toBe("true")
  })

  it("reads only the Node type the URL gives, as an old Logs link with one does", async () => {
    await mount(undefined, {}, { nodeType: "script" })
    await act(async () => {})

    expect(logs).toHaveBeenLastCalledWith(expect.objectContaining({ run: "r1", nodeType: "script" }))
  })

  it("tells the page when its Level or search changes, so the URL keeps them", async () => {
    const onLogs = vi.fn()
    await mount(undefined, {}, undefined, { onLogs })
    const level = host.querySelector<HTMLSelectElement>('select[aria-label="Level"]')!
    act(() => {
      level.value = "warn"
      level.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(onLogs).toHaveBeenLastCalledWith({ level: "warn" })

    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search"]')!
    act(() => {
      search.value = "red"
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    expect(onLogs).toHaveBeenLastCalledWith({ level: "warn", q: "red" })
  })

  it("shows the Node type it reads, and clears it like Level and search", async () => {
    const onLogs = vi.fn()
    await mount(undefined, {}, { nodeType: "agent", level: "fail" }, { onLogs })
    const type = host.querySelector<HTMLSelectElement>('select[aria-label="Node type"]')!
    expect(type.value).toBe("agent")

    act(() => {
      type.value = ""
      type.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(onLogs).toHaveBeenLastCalledWith({ level: "fail" })
    expect(logs).toHaveBeenLastCalledWith({ run: "r1", level: "fail" })
  })

  it("follows another link to the same Run, with other filters and another Node to open", async () => {
    logs.mockResolvedValue(page("succeeded", [line("plan", "finished"), line("build", "finished")]))
    await mount(undefined, {}, { level: "fail", q: "tests", node: "plan" })
    await act(async () => {})
    expect(expanded("plan")).toBe("true")

    await relink({ level: "warn", q: "lint", nodeType: "script", node: "build" })
    await act(async () => {})

    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Level"]')!.value).toBe("warn")
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Search"]')!.value).toBe("lint")
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Node type"]')!.value).toBe("script")
    expect(logs).toHaveBeenLastCalledWith({ run: "r1", level: "warn", nodeType: "script", q: "lint" })
    expect(expanded("build")).toBe("true")
  })

  it("doesn't call a Node the filters leave out not reached when the Run reached it", async () => {
    logs.mockResolvedValue(page("failed", [line("build", "failed", "tests red")]))
    await mount(undefined, {}, { level: "fail", node: "plan" })
    await failedRun()
    await act(async () => {})

    expect(row("build")).not.toBeNull()
    expect(host.textContent).not.toContain("not reached")
  })

  it("goes back to every Run's Logs from its All Logs button", async () => {
    const onClose = vi.fn()
    await mount(undefined, {}, undefined, { onClose })
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Back to every Run\'s Logs"]')!.click())

    expect(onClose).toHaveBeenCalledOnce()
  })

  it("has no All Logs button where there is nothing to go back to", async () => {
    await mount()

    expect(host.querySelector('button[aria-label="Back to every Run\'s Logs"]')).toBeNull()
  })

  it("shows the canvas and no Node rows on the Flow tab", async () => {
    await mount("flow")
    expect(tabNamed("Flow").getAttribute("aria-selected")).toBe("true")
    expect(host.querySelector("[data-testid=canvas]")).not.toBeNull()
    expect(row("plan")).toBeNull()
  })

  it("asks for the Timeline tab, and on it draws each Node attempt, opening a clicked bar's attempt", async () => {
    await mount()
    act(() => tabNamed("Timeline").click())
    expect(onTab).toHaveBeenCalledWith("timeline")
    const t = (s: number) => `2026-12-17T10:00:${String(s).padStart(2, "0")}.000Z`
    send({ kind: "run.started", at: t(0) }, { kind: "node.started", nodeId: "plan", at: t(0) }, { kind: "node.finished", nodeId: "plan", costUsd: 0.1, at: t(5) }, { kind: "node.started", nodeId: "build", at: t(5) }, { kind: "node.failed", nodeId: "build", reason: "tests red", at: t(9) }, { kind: "run.finished", status: "failed", at: t(9) })
    await act(async () => {})
    expect(tabNamed("Timeline").getAttribute("aria-selected")).toBe("true")
    expect(row("plan")).toBeNull()
    const lanes = [...host.querySelectorAll<HTMLElement>("[data-lane]")].map(l => l.dataset.lane)
    expect(lanes).toEqual(["run", "plan#1", "build#1"])
    const options = timelineDrawn.mock.lastCall![0]
    const running = options.series!.findIndex(s => (s as { name: string }).name === "running")
    act(() => (options.chart!.events!.dataPointSelection as (e: unknown, c: unknown, at: object) => void)(null, null, { seriesIndex: running, dataPointIndex: 1 }))
    expect(onNode).toHaveBeenCalledWith("build", { attempt: 1 })
    expect(tabNamed("Logs").getAttribute("aria-selected")).toBe("true")
  })

  it("asks for the other tab when one is clicked", async () => {
    await mount()
    act(() => tabNamed("Flow").click())
    expect(onTab).toHaveBeenCalledWith("flow")
  })

  it("hands the canvas the Run and Flow it already read, so the Flow tab reads neither again", async () => {
    await mount("flow")
    failedRun()
    const last = canvasProps.mock.calls.at(-1)![0]
    expect(last.overlay.status).toBe("failed")
    expect(last.loaded.flow).toEqual(flow)
    expect(runFlow).toHaveBeenCalledTimes(1)
  })

  it("jumps to a Node's row on the Logs tab, open and scrolled to, each time it is clicked on the canvas", async () => {
    logs.mockResolvedValue(page("succeeded", [line("plan", "finished"), line("build", "finished")]))
    await mount("flow")
    const pick = () => act(() => host.querySelector<HTMLButtonElement>("[data-testid=canvas] button")!.click())
    const expanded = () => row("build")!.querySelector("button[aria-expanded]")!.getAttribute("aria-expanded")
    pick()
    await act(async () => {})
    expect(onNode).toHaveBeenLastCalledWith("build")
    expect(tabNamed("Logs").getAttribute("aria-selected")).toBe("true")
    expect(expanded()).toBe("true")
    expect(row("build")!.dataset.highlight).toBe("true")
    expect(scrolled).toHaveBeenCalled()

    // Closed by hand, then picked on the canvas again: it opens again.
    act(() => row("build")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    expect(expanded()).toBe("false")
    act(() => tabNamed("Flow").click())
    scrolled.mockClear()
    pick()
    await act(async () => {})
    expect(expanded()).toBe("true")
    expect(scrolled).toHaveBeenCalled()
  })

  it("opens the row of the Node in the URL, scrolled to", async () => {
    logs.mockResolvedValue(page("succeeded", [line("plan", "finished"), line("build", "finished")]))
    await mount(undefined, {}, { node: "plan" })
    await act(async () => {})
    expect(expanded("plan")).toBe("true")
    expect(expanded("build")).toBe("false")
    expect(scrolled).toHaveBeenCalled()
  })

  it("opens the row of a link's Node at its attempt and part, and keeps what is picked there in the URL", async () => {
    attemptsOf.mockImplementation(async (_, nodeId) => (nodeId === "build" ? [ran(1, "failed", "flaky"), ran(2, "failed", "tests red")] : []))
    logs.mockResolvedValue(page("failed", [line("plan", "finished"), line("build", "failed", "tests red")]))
    await mount(undefined, {}, { node: "build", attempt: 1, part: "process" })
    await act(async () => {})
    const panel = row("build")!.querySelector("[data-node-panel]")!
    expect(panel.getAttribute("aria-label")).toBe("build, attempt 1")
    expect(panel.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain("Process")
    expect(panel.querySelector('[role="tabpanel"]')!.textContent).toContain("flaky")

    act(() => [...panel.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.includes("Input"))!.click())
    expect(onNode).toHaveBeenLastCalledWith("build", { attempt: 1, part: "input" })
    expect(row("build")!.querySelector("[data-node-panel]")!.getAttribute("aria-label")).toBe("build, attempt 1")
    expect([...row("build")!.querySelectorAll("button")].some(b => b.textContent === "copy link")).toBe(true)
  })

  it("puts a row opened by hand in the URL, and takes it out when closed", async () => {
    logs.mockResolvedValue(page("succeeded", [line("plan", "finished"), line("build", "finished")]))
    await mount()
    const toggle = () => act(() => row("plan")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    toggle()
    expect(onNode).toHaveBeenLastCalledWith("plan")
    toggle()
    expect(onNode).toHaveBeenLastCalledWith(undefined)
  })

  it("keeps the open Node's row open across a trip to the Flow tab", async () => {
    logs.mockResolvedValue(page("succeeded", [line("plan", "finished"), line("build", "finished")]))
    await mount()
    act(() => row("plan")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    act(() => tabNamed("Flow").click())
    act(() => tabNamed("Logs").click())
    await act(async () => {})
    expect(expanded("plan")).toBe("true")
  })

  it("takes a hand-opened row out of the URL when the live Node moves on, so a trip to Flow and back follows the live Node", async () => {
    logs.mockResolvedValue(page("running", [line("plan", "finished"), line("build", "running"), line("ask", "running")]))
    await mount(undefined, { status: "running" })
    send({ kind: "run.started" }, { kind: "node.started", nodeId: "plan" }, { kind: "node.finished", nodeId: "plan", costUsd: 0.1 }, { kind: "node.started", nodeId: "build" })
    act(() => row("plan")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    expect(onNode).toHaveBeenLastCalledWith("plan")

    send({ kind: "node.finished", nodeId: "build" }, { kind: "node.started", nodeId: "ask" })
    expect(onNode).toHaveBeenLastCalledWith(undefined)

    act(() => tabNamed("Flow").click())
    act(() => tabNamed("Logs").click())
    await act(async () => {})
    expect(expanded("ask")).toBe("true")
    expect(expanded("plan")).toBe("false")
  })

  it("keeps the URL's Node open while a live Run's past Events replay over several frames", async () => {
    logs.mockResolvedValue(page("running", [line("plan", "finished"), line("build", "running"), line("ask", "running")]))
    await mount(undefined, { status: "running" }, { node: "plan" })
    // One frame each, with no quiet frame between: still the replay.
    const inFrame = (...events: Record<string, unknown>[]) => act(() => {
      for (const e of events) runSocket().send(e)
      vi.advanceTimersByTime(16)
    })
    inFrame({ kind: "run.started" }, { kind: "node.started", nodeId: "plan" })
    inFrame({ kind: "node.finished", nodeId: "plan", costUsd: 0.1 }, { kind: "node.started", nodeId: "build" })
    inFrame({ kind: "node.finished", nodeId: "build" }, { kind: "node.started", nodeId: "ask" })
    act(() => { vi.advanceTimersByTime(40) })
    await act(async () => {})
    expect(expanded("plan")).toBe("true")
    expect(onNode).not.toHaveBeenCalledWith(undefined)
  })

  it("keeps the URL's Node open while the Run's past Events replay", async () => {
    await mount(undefined, {}, { node: "plan" })
    failedRun()
    await act(async () => {})
    expect(expanded("plan")).toBe("true")
    expect(expanded("build")).toBe("false")
    expect(onNode).not.toHaveBeenCalledWith(undefined)
  })

  it("opens the row of a Node the URL changes to, and closes it when the URL drops it", async () => {
    await mount(undefined, {}, { node: "plan" })
    failedRun()
    act(() => urlNode("build"))
    await act(async () => {})
    expect(expanded("build")).toBe("true")
    expect(expanded("plan")).toBe("false")

    act(() => urlNode(undefined))
    act(() => row("build")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    act(() => urlNode("plan"))
    expect(expanded("plan")).toBe("true")
    act(() => urlNode(undefined))
    expect(expanded("plan")).toBe("false")
  })

  it("switches tabs with L and F", async () => {
    await mount()
    const press = (key: string) => act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })) })
    press("f")
    expect(onTab).toHaveBeenLastCalledWith("flow")
    expect(tabNamed("Flow").getAttribute("aria-selected")).toBe("true")
    press("l")
    expect(onTab).toHaveBeenLastCalledWith(undefined)
    press("F")
    expect(onTab).toHaveBeenLastCalledWith("flow")
    press("L")
    expect(onTab).toHaveBeenLastCalledWith(undefined)
    expect(tabNamed("Logs").getAttribute("aria-selected")).toBe("true")
  })

  it("leaves the tab alone while typing L or F in a field", async () => {
    await mount()
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search"]')!
    search.focus()
    for (const key of ["f", "l", "F", "L"]) act(() => { search.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })) })
    expect(onTab).not.toHaveBeenCalled()
    expect(tabNamed("Logs").getAttribute("aria-selected")).toBe("true")
  })

  it("opens a failed Run with its failing Node's row open and scrolled to", async () => {
    await mount()
    failedRun()
    await act(async () => {})
    const build = row("build")!
    expect(build.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true")
    expect(build.dataset.highlight).toBe("true")
    expect(scrolled).toHaveBeenCalled()
    // The Node log drawer's content, in the row: what the Node's attempt did.
    expect(build.querySelector(":scope > div:not([data-row])")?.textContent).toContain("tests red")
    expect(row("plan")!.querySelector(":scope > div:not([data-row])")).toBeNull()
    expect(row("plan")!.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false")
  })

  it("opens and closes any Node's row in place", async () => {
    await mount()
    failedRun()
    const plan = row("plan")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!
    act(() => plan.click())
    expect(plan.getAttribute("aria-expanded")).toBe("true")
    act(() => plan.click())
    expect(plan.getAttribute("aria-expanded")).toBe("false")
  })

  it("has no Run panel and no Node log drawer", async () => {
    await mount()
    failedRun()
    expect(host.querySelector('[aria-label="Run"]')).toBeNull()
    expect(host.querySelector('[aria-label="Node log"]')).toBeNull()
  })

  it("badges the Logs tab with how many Nodes failed", async () => {
    await mount()
    failedRun()
    expect(tabNamed("Logs").textContent).toContain("1 failed")
  })

  it("badges the Logs tab when a Human Node asks, and shows its question with a way to answer in its row", async () => {
    logs.mockResolvedValue(page("waiting", [line("plan", "finished"), { ...line("ask", "waiting"), type: "human" }]))
    await mount(undefined, { status: "waiting" })
    send(
      { kind: "run.started" }, { kind: "node.started", nodeId: "plan" }, { kind: "node.finished", nodeId: "plan", costUsd: 0.1 },
      { kind: "node.started", nodeId: "ask" },
      { kind: "node.waiting", seq: 5, nodeId: "ask", question: "Ship it?", until: "2026-12-18T10:00:00.000Z", options: { kind: "choice", choices: ["yes", "no"] } },
    )
    expect(tabNamed("Logs").textContent).toContain("asks")
    expect(tabNamed("Logs").textContent).not.toContain("failed")
    const ask = row("ask")!
    expect(ask.textContent).toContain("Ship it?")
    const yes = [...ask.querySelectorAll("button")].find(b => b.textContent === "yes")
    expect(yes).toBeDefined()
    answer.mockResolvedValue({ ok: true })
    await act(async () => yes!.click())
    // With the seq of the wait it showed, so the server refuses it once ask has moved on.
    expect(answer).toHaveBeenCalledWith("r1", "ask", "yes", 5)
  })

  it("follows the live Node while the Run goes", async () => {
    logs.mockResolvedValue(page("running", [line("plan", "finished"), line("build", "running")]))
    await mount(undefined, { status: "running" })
    send({ kind: "run.started" }, { kind: "node.started", nodeId: "plan" }, { kind: "node.finished", nodeId: "plan", costUsd: 0.1 }, { kind: "node.started", nodeId: "build" })
    expect(row("build")!.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true")
    expect(row("plan")!.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false")
  })

  it("reads the Logs once more when the Run finishes, so the rows show how it ended", async () => {
    logs.mockResolvedValue(page("running", [line("plan", "finished"), line("build", "running")]))
    await mount(undefined, { status: "running" })
    send({ kind: "run.started" }, { kind: "node.started", nodeId: "plan" }, { kind: "node.finished", nodeId: "plan", costUsd: 0.1 }, { kind: "node.started", nodeId: "build" })
    expect(row("build")!.textContent).not.toContain("tests red")

    logs.mockResolvedValue(page("failed", [line("plan", "finished"), line("build", "failed", "tests red")]))
    send({ kind: "node.failed", nodeId: "build", error: "tests red" }, { kind: "run.finished", status: "failed" })
    await act(async () => {})
    expect(row("build")!.textContent).toContain("tests red")
  })

  it("sets a retried Run's failure aside: no failed badge, a status that isn't failed, and Stop", async () => {
    await mount()
    failedRun()
    expect(tabNamed("Logs").textContent).toContain("1 failed")
    send({ kind: "run.retried", from: "build", by: "alex" })
    await act(async () => {})
    expect(tabNamed("Logs").textContent).not.toContain("failed")
    const header = host.querySelector("header")!
    expect(header.textContent).not.toContain("failed")
    expect(header.textContent).toContain("running")
    expect(header.querySelector('button[aria-label="Stop"]')).not.toBeNull()
  })

  it("follows the live Node again once it moves on from a row opened by hand, and opens the failing Node when the Run fails", async () => {
    logs.mockResolvedValue(page("running", [line("plan", "finished"), line("build", "running"), line("ask", "running")]))
    await mount(undefined, { status: "running" })
    send({ kind: "run.started" }, { kind: "node.started", nodeId: "plan" }, { kind: "node.finished", nodeId: "plan", costUsd: 0.1 }, { kind: "node.started", nodeId: "build" })
    expect(expanded("build")).toBe("true")

    act(() => row("plan")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    expect(expanded("plan")).toBe("true")
    expect(expanded("build")).toBe("false")

    send({ kind: "node.finished", nodeId: "build" }, { kind: "node.started", nodeId: "ask" })
    expect(expanded("ask")).toBe("true")
    expect(expanded("plan")).toBe("false")

    act(() => row("plan")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    send({ kind: "node.failed", nodeId: "ask", error: "no answer" }, { kind: "run.finished", status: "failed" })
    expect(expanded("ask")).toBe("true")
    expect(expanded("plan")).toBe("false")
  })

  it("opens a row for a Node the Run never reached when it is picked on the canvas", async () => {
    await mount("flow")
    failedRun()
    act(() => [...host.querySelectorAll<HTMLButtonElement>("[data-testid=canvas] button")].find(b => b.textContent === "pick ask")!.click())
    await act(async () => {})
    expect(expanded("ask")).toBe("true")
    expect(row("ask")!.textContent).toContain("not reached")
    await act(async () => {})
    expect(row("ask")!.textContent).toContain("Not reached in this Run.")
  })

  it("starts the question's form afresh when a Human Node asks again on a later pass", async () => {
    logs.mockResolvedValue(page("waiting", [{ ...line("ask", "waiting"), type: "human" }]))
    await mount(undefined, { status: "waiting" })
    send({ kind: "run.started" }, { kind: "node.started", nodeId: "ask" }, { kind: "node.waiting", nodeId: "ask", question: "Ship it?", until: "2026-12-18T10:00:00.000Z" })
    const answer = () => row("ask")!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Your answer"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(answer(), "yes, ship")
      answer().dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(answer().value).toBe("yes, ship")

    send({ kind: "node.finished", nodeId: "ask" }, { kind: "node.started", nodeId: "ask" }, { kind: "node.waiting", nodeId: "ask", question: "Ship it?", until: "2026-12-19T10:00:00.000Z" })
    expect(answer().value).toBe("")
  })

  it("folds a retried Run's events: its header, failed badge and Logs show the pass after the retry", async () => {
    await mount()
    failedRun()
    expect(tabNamed("Logs").textContent).toContain("1 failed")
    expect(expanded("build")).toBe("true")

    send({ kind: "run.retried", from: "plan", by: "sam" }, { kind: "node.started", nodeId: "plan" })
    await act(async () => {})
    const header = host.querySelector("header")!
    expect(header.querySelector(".badge-xs")?.textContent).toBe("running")
    expect(tabNamed("Logs").textContent).not.toContain("failed")
    expect(expanded("plan")).toBe("true")

    // The Logs stream sends the Run as it goes again, which replaces the failed copy.
    act(() => logsSocket().send({ entries: [{ ...page("running", [line("plan", "running")]).items[0]!, seq: 99 }] } as never))
    expect(row("build")).toBeNull()
    expect(expanded("plan")).toBe("true")
  })

  it("shows the Flow's name and the Run's subject in its header", async () => {
    await mount()
    const header = host.querySelector("header")!
    expect(header.textContent).toContain("Ticket to PR")
    expect(header.textContent).toContain("FL0-35")
    expect(header.textContent).toContain("Live run overlay")
  })
})

// A going Run's rows: plan finished, build failed once and is running again; ship's row is for a Node not reached.
describe("a Node's row on the Logs tab", () => {
  const own = { budgetUsd: 2, maxAttempts: 5, flow: { budgetUsd: 2, maxAttempts: 5 } }
  const inForce: LimitsInForce = { runId: "r1", spentUsd: 0.5, budget: { usd: 13, flowUsd: 13 }, nodes: { build: own, plan: own } }
  const detail = (id: string) => row(id)!.querySelector<HTMLElement>(":scope > div:not([data-row])")!
  const toggle = (id: string) => act(() => row(id)!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
  const attempts = (id: string) => detail(id).querySelector<HTMLInputElement>('input[aria-label="Attempts"]')!
  const type = (input: HTMLInputElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  const going = async (...events: Record<string, unknown>[]) => {
    logs.mockResolvedValue(page("running", [line("plan", "finished"), line("build", "running"), line("ship", "finished")]))
    await mount(undefined, { status: "running" })
    send({ kind: "run.started" }, ...events)
    await act(async () => {})
  }
  const replay = () => going(
    { kind: "node.started", nodeId: "plan" },
    { kind: "node.log", nodeId: "plan", entry: { kind: "output", stream: "stdout", text: "planned" } },
    { kind: "node.finished", nodeId: "plan", costUsd: 0.5 },
    { kind: "node.started", nodeId: "build" },
    { kind: "node.log", nodeId: "build", entry: { kind: "output", stream: "stderr", text: "first try" } },
    { kind: "node.retrying", nodeId: "build", reason: "tests red" },
    { kind: "node.started", nodeId: "build" },
    { kind: "node.log", nodeId: "build", entry: { kind: "output", stream: "stdout", text: "second try" } },
  )

  it("opens the newest attempt, and another from its own row, which the URL then names", async () => {
    attemptsOf.mockImplementation(async (_, nodeId) => (nodeId === "build" ? [ran(1, "retrying", "first try"), ran(2, "running", "second try")] : []))
    const tried = { ...line("build", "running"), attempts: 2, attemptLines: [
      { attempt: 1, startedAt: "2026-12-17T10:00:00.000Z", durationMs: 1000, costUsd: 0, state: "failed" as const, reason: "tests red" },
      { attempt: 2, startedAt: "2026-12-17T10:00:05.000Z", costUsd: 0, state: "running" as const, waitedMs: 4000 },
    ] }
    logs.mockResolvedValue(page("running", [line("plan", "finished"), tried]))
    await mount(undefined, { status: "running" })
    send({ kind: "run.started" }, { kind: "node.started", nodeId: "build" }, { kind: "node.retrying", nodeId: "build", reason: "tests red" }, { kind: "node.started", nodeId: "build" })
    await act(async () => {})
    const attempt = (n: number) => row("build")!.querySelector<HTMLElement>(`li[data-attempt="${n}"]`)!
    expect(attempt(2).querySelector("[data-node-panel]")!.textContent).toContain("second try")

    await act(async () => attempt(1).querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    expect(attempt(1).querySelector("[data-node-panel]")!.textContent).toContain("first try")
    expect(attempt(2).querySelector("[data-node-panel]")).toBeNull()
    expect(onNode).toHaveBeenLastCalledWith("build", { attempt: 1 })
    // The row names the Node and the attempt, so the panel does neither.
    expect(attempt(1).querySelector('[data-node-panel] [aria-label="Attempt"]')).toBeNull()
  })

  it("says so when the Run never reached the Node", async () => {
    await replay()
    toggle("ship")
    await act(async () => {})
    expect(detail("ship").textContent).toContain("Not reached in this Run.")
  })

  it("shows a Node's limits in a going Run, and Apply posts them for that Node", async () => {
    limits.mockResolvedValue(inForce)
    setLimits.mockResolvedValue({ kind: "applied", limits: inForce })
    await replay()
    expect(detail("build").querySelector('[aria-label="Limits"]')?.textContent).toContain("attempt 2 of 5")
    type(attempts("build"), "6")
    await act(async () => { [...detail("build").querySelectorAll("button")].find(b => b.textContent === "Apply to this Run")!.click() })
    expect(setLimits).toHaveBeenCalledWith("r1", { nodes: { build: { maxAttempts: 6 } } })
  })

  it("checks a Node's budget against its current attempt, as the budget caps each attempt and not their total", async () => {
    limits.mockResolvedValue(inForce)
    setLimits.mockResolvedValue({ kind: "applied", limits: inForce })
    await going(
      { kind: "node.started", nodeId: "build" }, { kind: "node.failed", nodeId: "build", reason: "tests red", costUsd: 2 },
      { kind: "node.started", nodeId: "build" }, { kind: "node.failed", nodeId: "build", reason: "tests red", costUsd: 2 },
      { kind: "node.started", nodeId: "build" },
    )
    type(detail("build").querySelector<HTMLInputElement>('input[aria-label="Node budget"]')!, "3")
    expect(detail("build").querySelector('[role="alert"]')).toBeNull()
    await act(async () => { [...detail("build").querySelectorAll("button")].find(b => b.textContent === "Apply to this Run")!.click() })
    expect(setLimits).toHaveBeenCalledWith("r1", { nodes: { build: { budgetUsd: 3 } } })
  })

  it("counts the attempts of a looped Node's current pass, as the engine counts them again on each pass", async () => {
    const three = { budgetUsd: 2, maxAttempts: 3, flow: { budgetUsd: 2, maxAttempts: 3 } }
    limits.mockResolvedValue({ ...inForce, nodes: { build: three, plan: three } })
    await going({ kind: "node.started", nodeId: "build" }, { kind: "node.finished", nodeId: "build", costUsd: 1 }, { kind: "node.started", nodeId: "build" })
    expect(detail("build").querySelector('[aria-label="Limits"]')?.textContent).toContain("attempt 1 of 3")
  })

  it("keeps a paid retry's cost in the Node's spend once its next attempt starts", async () => {
    limits.mockResolvedValue(inForce)
    await going({ kind: "node.started", nodeId: "build" }, { kind: "node.retrying", nodeId: "build", reason: "tests red", costUsd: 1.5 }, { kind: "node.started", nodeId: "build" })
    const card = detail("build").querySelector('[aria-label="Limits"]')!.textContent
    expect(card).toContain("$0 this attempt")
    expect(card).toContain("$1.50 in all")
  })

  it("starts afresh on another Node, so a value typed for one is never posted for the next", async () => {
    limits.mockResolvedValue(inForce)
    await replay()
    type(attempts("build"), "9")
    toggle("plan")
    expect(row("build")!.querySelector(":scope > div:not([data-row])")).toBeNull()
    expect(attempts("plan").value).toBe("5")
  })
})

describe("RunLogsTab", () => {
  it("opens a picked Node's row each time it is picked, the same Node again included", async () => {
    logs.mockResolvedValue(page("succeeded", [line("plan", "finished"), line("build", "finished")]))
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    const overlay = { ...emptyOverlay("r1"), status: "succeeded" }
    const show = (n: number) => act(async () => root.render(<RunLogsTab run={{ ...run, status: "succeeded" }} overlay={overlay} events={[]} onLimitsChanged={() => {}} focus={{ id: "build", n }} />))
    unmount = () => { act(() => root.unmount()); host.remove() }
    await show(1)
    expect(expanded("build")).toBe("true")

    act(() => row("build")!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    expect(expanded("build")).toBe("false")

    await show(2)
    expect(expanded("build")).toBe("true")
  })

  it("opens the source Node's row at its Output when a traced value is clicked", async () => {
    const traced: Attempt = { ...ran(1, "failed", "tests red"), input: { fields: { prompt: { template: "Build {{nodes.plan.output.plan}}", value: "Build the plan", refs: [{ ref: "nodes.plan.output.plan", value: "the plan" }] } } } }
    attemptsOf.mockImplementation(async (_, nodeId) => (nodeId === "build" ? [traced] : nodeId === "plan" ? [{ ...ran(1, "failed", "planned"), outcome: { kind: "failed", output: { plan: "the plan" } } }] : []))
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    const opened = vi.fn()
    unmount = () => { act(() => root.unmount()); host.remove() }
    await act(async () => root.render(<RunLogsTab run={run} overlay={{ ...emptyOverlay("r1"), status: "failed" }} events={[]} onLimitsChanged={() => {}} flow={flow} flowNodes={flow.nodes.map(n => ({ id: n.id, type: n.type }))} onOpen={opened} />))
    await act(async () => {})
    expect(expanded("build")).toBe("true")
    act(() => [...row("build")!.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.includes("Input"))!.click())
    act(() => row("build")!.querySelector<HTMLElement>('[title="{{nodes.plan.output.plan}}"]')!.click())
    await act(async () => {})
    expect(expanded("plan")).toBe("true")
    expect(opened).toHaveBeenLastCalledWith("plan")
    expect(row("plan")!.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain("Output")
  })

  it("links a trigger value in a Node's Input to the URL in the Run's trigger", async () => {
    const keyed: Attempt = { ...ran(1, "failed", "tests red"), input: { fields: { prompt: { template: "Build {{trigger.issue.key}}", value: "Build PROJ-9", refs: [{ ref: "trigger.issue.key", value: "PROJ-9" }] } } } }
    attemptsOf.mockImplementation(async (_, nodeId) => (nodeId === "build" ? [keyed] : []))
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    unmount = () => { act(() => root.unmount()); host.remove() }
    const started = { runId: "r1", seq: 0, at: run.startedAt, kind: "run.started", trigger: { issue: { key: "PROJ-9", url: "https://tracker.test/PROJ-9" } } }
    await act(async () => root.render(<RunLogsTab run={run} overlay={{ ...emptyOverlay("r1"), status: "failed" }} events={[started]} onLimitsChanged={() => {}} flow={flow} />))
    await act(async () => {})
    act(() => [...row("build")!.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.includes("Input"))!.click())
    expect(row("build")!.querySelector<HTMLAnchorElement>('a[title="{{trigger.issue.key}}"]')!.href).toBe("https://tracker.test/PROJ-9")
  })
})

describe("a running subflow Node on the Logs tab", () => {
  const at = "2026-12-17T10:00:00.000Z"
  const parentFlow = { ...flow, nodes: [...flow.nodes, { id: "fix", type: "subflow", label: "Fix lint", flow: "child", x: 900, y: 0 }] } as Flow
  const childFlow = { ...emptyFlow(), id: "child", name: "Child", nodes: [{ id: "start", type: "trigger", label: "Start", x: 0, y: 0 }, { id: "build", type: "script", label: "Build", cmd: ["true"], x: 300, y: 0 }], edges: [] } as unknown as Flow
  const childEntry = { kind: "child", index: 0, total: 1, runId: "c1", status: "running" }
  const childSocket = () => FakeSocket.all.find(s => s.url.endsWith("/ws/runs/c1"))
  const fixRow = () => row("fix")!

  async function start() {
    runFlow.mockImplementation(async id => ({ flow: id === "c1" ? childFlow : parentFlow, exact: true }) as RunFlow)
    attemptsOf.mockImplementation(async (_, nodeId) => (nodeId === "fix" ? [{ attempt: 1, startedAt: at, log: { entries: [{ ...childEntry, at }] }, outcome: { kind: "running" } } as Attempt] : []))
    logs.mockResolvedValue(page("running", [line("plan", "finished"), { ...line("fix", "running"), type: "subflow", label: "Fix lint" }]))
    await mount(undefined, { status: "running" })
    send({ kind: "run.started" }, { kind: "node.started", nodeId: "fix" }, { kind: "node.log", nodeId: "fix", entry: childEntry })
    await act(async () => {})
    act(() => {
      childSocket()!.send({ runId: "c1", kind: "node.started", nodeId: "build" })
      childSocket()!.send({ runId: "c1", kind: "node.log", nodeId: "build", entry: { kind: "output", stream: "stdout", text: "compiling" } })
      vi.advanceTimersToNextFrame()
    })
    await act(async () => {})
  }

  it("names the child's running Node and its newest line in the row's Note", async () => {
    await start()
    const live = fixRow().querySelector("[data-live-line]")
    expect(live?.textContent).toContain("Build")
    expect(live?.textContent).toContain("compiling")
  })

  it("opens the subflow's Process on the child's steps, not a Node's own Process", async () => {
    await start()
    // A live Run opens its running Node's row by itself.
    expect(fixRow().querySelector("button[aria-expanded]")!.getAttribute("aria-expanded")).toBe("true")
    const process = [...fixRow().querySelectorAll<HTMLElement>('[role="tab"], button')].find(b => b.textContent?.startsWith("Process"))
    if (process) act(() => process.click())
    await act(async () => {})
    const steps = fixRow().querySelector('[role="group"][aria-label="Steps"]')
    expect(steps?.textContent).toContain("Build")
    expect(steps?.querySelector('[aria-pressed="true"]')?.getAttribute("aria-label")).toMatch(/^Build, running/)
  })
})
