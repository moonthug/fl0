// @vitest-environment happy-dom
import type { ApexOptions } from "apexcharts"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RunEventView, RunSummary } from "../lib/runLog.ts"
import { RunTimelineTab } from "./RunTimelineTab.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const drawn = vi.fn<(options: ApexOptions) => void>()
vi.mock("./Chart.tsx", () => ({ Chart: ({ options }: { options: ApexOptions }) => { drawn(options); return <div data-testid="chart" /> } }))

const childRun = vi.fn<(id: string) => Promise<unknown>>()
const childFlow = vi.fn<(id: string) => Promise<unknown>>()
vi.mock("../lib/api.ts", () => ({ api: { run: (id: string) => childRun(id), runFlow: (id: string) => childFlow(id) } }))

const T0 = Date.parse("2027-01-01T10:00:00.000Z")
let seq = 0
const at = (m: number, e: Record<string, unknown>, runId = "r1") => ({ runId, seq: ++seq, at: new Date(T0 + m * 60_000).toISOString(), ...e }) as RunEventView

const run = { id: "r1", flowId: "ticket-to-pr", flowVersion: 1, status: "succeeded", startedAt: new Date(T0).toISOString() } as RunSummary
const events = [
  at(0, { kind: "run.started" }),
  at(0, { kind: "node.started", nodeId: "ask" }),
  at(1, { kind: "node.waiting", nodeId: "ask", until: "x" }),
  at(10, { kind: "node.answered", nodeId: "ask" }),
  at(10, { kind: "node.finished", nodeId: "ask", costUsd: 0 }),
  at(10, { kind: "node.queued", nodeId: "build", provider: "claude", holders: [] }),
  at(13, { kind: "node.started", nodeId: "build" }),
  at(20, { kind: "node.finished", nodeId: "build", costUsd: 1.25 }),
  at(20, { kind: "node.started", nodeId: "each" }),
  at(20, { kind: "node.log", nodeId: "each", entry: { kind: "child", index: 0, total: 1, runId: "c1", status: "running" } }),
  at(25, { kind: "node.finished", nodeId: "each", costUsd: 0 }),
  at(25, { kind: "run.finished", status: "succeeded" }),
]
const flowNodes = [{ id: "ask", label: "Ask Alex", type: "human" }, { id: "build", label: "Build", type: "agent" }, { id: "each", label: "Each ticket", type: "subflow" }]

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let unmount = () => {}
const draw = (shown: RunEventView[]) => act(async () => root.render(<RunTimelineTab run={run} events={shown} flowNodes={flowNodes} onOpen={onOpen} />))
const onOpen = vi.fn()
beforeEach(async () => {
  drawn.mockReset()
  onOpen.mockReset()
  childRun.mockReset().mockResolvedValue({ id: "c1", events: [at(20, { kind: "node.started", nodeId: "plan" }, "c1"), at(24, { kind: "node.finished", nodeId: "plan", costUsd: 0 }, "c1")] })
  childFlow.mockReset().mockReturnValue(new Promise(() => {}))
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await draw(events)
  unmount = () => { act(() => root.unmount()); host.remove() }
})
afterEach(() => unmount())

const rows = () => [...host.querySelectorAll<HTMLElement>("[data-lane]")]
const options = () => drawn.mock.lastCall![0]
type Tipper = (at: { seriesIndex: number; dataPointIndex: number }) => string
const seriesOf = (name: string) => options().series!.findIndex(s => (s as { name: string }).name === name)

describe("RunTimelineTab", () => {
  it("lists the Run, then each Node visit in start order, with its segments named", () => {
    expect(rows().map(r => r.dataset.lane)).toEqual(["run", "ask#1", "build#1", "each#1"])
    expect(rows()[0]!.textContent).toContain("25m")
    expect(rows()[1]!.textContent).toContain("Ask Alex")
    expect(rows()[1]!.textContent).toContain("a person 9m")
    expect(rows()[2]!.textContent).toMatch(/queued 3m.*running 7m/)
    expect(host.textContent).toMatch(/queued.*running.*a person.*backoff/)
    expect(host.querySelector("[data-axis]")!.textContent).toMatch(/^0s.*25m/)
  })

  it("draws a human Node's wait in the waiting colour and a queued agent's bar starting queued", () => {
    const o = options()
    const waiting = (o.series![seriesOf("waiting")] as { data: { x: string; y: number[] }[] }).data
    const queued = (o.series![seriesOf("queued")] as { data: { x: string; y: number[] }[] }).data
    expect(waiting).toEqual([{ x: "ask#1", y: [T0 + 60_000, T0 + 600_000] }])
    expect(queued).toEqual([{ x: "build#1", y: [T0 + 600_000, T0 + 780_000] }])
    expect((o.colors as string[])[seriesOf("waiting")]).toBe("var(--state-wait)")
  })

  it("tips a bar with its duration and cost", () => {
    const shown = (options().tooltip!.custom as Tipper)({ seriesIndex: seriesOf("running"), dataPointIndex: 1 })
    expect(shown).toContain("Build")
    expect(shown).toContain("10m 0s")
    expect(shown).toContain("$1.25")
  })

  it("opens the attempt of a clicked bar", () => {
    const select = options().chart!.events!.dataPointSelection as (e: unknown, c: unknown, at: { seriesIndex: number; dataPointIndex: number }) => void
    select(null, null, { seriesIndex: seriesOf("queued"), dataPointIndex: 0 })
    expect(onOpen).toHaveBeenCalledWith("build", 1)
  })

  it("folds a subflow row open to its child Run's rows", async () => {
    const toggle = rows()[3]!.querySelector<HTMLButtonElement>("button[aria-expanded]")!
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    await act(async () => toggle.click())
    expect(childRun).toHaveBeenCalledWith("c1")
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(rows().map(r => r.dataset.lane)).toEqual(["run", "ask#1", "build#1", "each#1", "c1/plan#1"])
  })

  it("keeps a child Run's Node names when its Flow is read before its Events", async () => {
    let answerRun: (v: unknown) => void = () => {}
    childRun.mockReset().mockReturnValue(new Promise(r => { answerRun = r }))
    childFlow.mockResolvedValue({ flow: { nodes: [{ id: "plan", label: "Plan it", type: "agent" }] } })
    await act(async () => rows()[3]!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    await act(async () => answerRun({ id: "c1", events: [at(20, { kind: "node.started", nodeId: "plan" }, "c1")] }))
    expect(rows()[4]!.textContent).toContain("Plan it")
  })

  it("reads a child Run again when its parent hears it ended, so its bars stop growing", async () => {
    childRun.mockReset().mockResolvedValueOnce({ id: "c1", events: [at(20, { kind: "node.started", nodeId: "plan" }, "c1")] })
      .mockResolvedValueOnce({ id: "c1", events: [at(20, { kind: "node.started", nodeId: "plan" }, "c1"), at(22, { kind: "node.finished", nodeId: "plan", costUsd: 0 }, "c1"), at(22, { kind: "node.started", nodeId: "ship" }, "c1"), at(24, { kind: "node.finished", nodeId: "ship", costUsd: 0 }, "c1"), at(24, { kind: "run.finished", status: "succeeded" }, "c1")] })
    const ended = [...events.slice(0, -2), at(24, { kind: "node.log", nodeId: "each", entry: { kind: "child", index: 0, total: 1, runId: "c1", status: "succeeded" } }), ...events.slice(-2)]
    await act(async () => rows()[3]!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    expect(rows().map(r => r.dataset.lane)).toEqual(["run", "ask#1", "build#1", "each#1", "c1/plan#1"])
    await draw(ended)
    expect(childRun).toHaveBeenCalledTimes(2)
    expect(rows().map(r => r.dataset.lane)).toEqual(["run", "ask#1", "build#1", "each#1", "c1/plan#1", "c1/ship#1"])
  })

  it("reads a child Run again when its row is reopened after the read failed", async () => {
    childRun.mockReset().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ id: "c1", events: [at(20, { kind: "node.started", nodeId: "plan" }, "c1")] })
    const toggle = () => act(async () => rows()[3]!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    await toggle()
    expect(rows()[4]!.textContent).toContain("Could not load")
    await toggle()
    await toggle()
    expect(rows()[4]!.dataset.lane).toBe("c1/plan#1")
  })

  it("keeps the latest read of a child Run when an earlier one answers last", async () => {
    const answers: ((v: unknown) => void)[] = []
    childRun.mockReset().mockImplementation(() => new Promise(r => { answers.push(r) }))
    await act(async () => rows()[3]!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    const ended = [...events.slice(0, -2), at(24, { kind: "node.log", nodeId: "each", entry: { kind: "child", index: 0, total: 1, runId: "c1", status: "succeeded" } }), ...events.slice(-2)]
    await draw(ended)
    expect(answers).toHaveLength(2)
    await act(async () => answers[1]!({ id: "c1", events: [at(20, { kind: "node.started", nodeId: "plan" }, "c1"), at(22, { kind: "node.finished", nodeId: "plan", costUsd: 0 }, "c1"), at(22, { kind: "node.started", nodeId: "ship" }, "c1"), at(24, { kind: "node.finished", nodeId: "ship", costUsd: 0 }, "c1")] }))
    await act(async () => answers[0]!({ id: "c1", events: [at(20, { kind: "node.started", nodeId: "plan" }, "c1")] }))
    expect(rows().map(r => r.dataset.lane)).toEqual(["run", "ask#1", "build#1", "each#1", "c1/plan#1", "c1/ship#1"])
  })

  it("reads an open child Run again every few seconds while it is going, and stops once it has ended", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      const going = { id: "c1", events: [at(20, { kind: "node.started", nodeId: "plan" }, "c1")] }
      const done = { id: "c1", events: [...going.events, at(21, { kind: "node.finished", nodeId: "plan", costUsd: 0 }, "c1"), at(21, { kind: "node.started", nodeId: "ship" }, "c1"), at(22, { kind: "node.finished", nodeId: "ship", costUsd: 0 }, "c1"), at(22, { kind: "run.finished", status: "succeeded" }, "c1")] }
      childRun.mockReset().mockResolvedValueOnce(going).mockResolvedValue(done)
      await act(async () => rows()[3]!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
      expect(childRun).toHaveBeenCalledTimes(1)
      await act(async () => { vi.advanceTimersByTime(5000) })
      expect(childRun).toHaveBeenCalledTimes(2)
      expect(rows().map(r => r.dataset.lane)).toContain("c1/ship#1")
      await act(async () => { vi.advanceTimersByTime(20_000) })
      expect(childRun).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("reads a child Run afresh when its row is folded away and opened again", async () => {
    const toggle = () => act(async () => rows()[3]!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    await toggle()
    await toggle()
    await toggle()
    expect(childRun).toHaveBeenCalledTimes(2)
  })

  it("counts only attempts that started in a row's tries, not a backoff a stop cut short", async () => {
    await draw([
      at(0, { kind: "run.started" }),
      at(0, { kind: "node.started", nodeId: "build" }),
      at(2, { kind: "node.retrying", nodeId: "build", attempt: 1, delaySec: 600, reason: "flaky", costUsd: 0.2 }),
      at(4, { kind: "run.finished", status: "stopped" }),
    ])
    const build = rows().find(r => r.dataset.lane === "build#1")!
    expect(build.textContent).not.toContain("tries")
    expect(build.textContent).toContain("#1")
  })

  it("says how many attempts a retried row took", async () => {
    await draw([
      at(0, { kind: "node.started", nodeId: "build" }),
      at(2, { kind: "node.retrying", nodeId: "build", attempt: 1, delaySec: 60, reason: "flaky" }),
      at(3, { kind: "node.started", nodeId: "build" }),
      at(5, { kind: "node.finished", nodeId: "build", costUsd: 0 }),
    ])
    expect(rows().find(r => r.dataset.lane === "build#1")!.textContent).toContain("↳ 2 tries")
  })

  it("logs no React errors before the Run's Events arrive, and draws no ticks for a Run that has lasted no time", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await draw([])
      expect(errors).not.toHaveBeenCalled()
      expect(host.querySelector("[data-axis]")!.querySelectorAll("[data-tick]")).toHaveLength(0)
    } finally {
      errors.mockRestore()
    }
  })

  it("keeps the last tick inside the axis, on one line", () => {
    const ticks = [...host.querySelectorAll<HTMLElement>("[data-axis] [data-tick]")]
    expect(ticks.length).toBeGreaterThan(2)
    expect(ticks.every(t => t.className.includes("whitespace-nowrap"))).toBe(true)
    expect(ticks.at(-1)!.className).toContain("-translate-x-full")
    expect(ticks[0]!.className).not.toContain("translate")
  })

  it("doesn't poll a going child again while its last read is still out", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    try {
      childRun.mockReset().mockResolvedValueOnce({ id: "c1", events: [at(20, { kind: "node.started", nodeId: "plan" }, "c1")] }).mockReturnValue(new Promise(() => {}))
      await act(async () => rows()[3]!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
      await act(async () => { vi.advanceTimersByTime(5000) })
      expect(childRun).toHaveBeenCalledTimes(2)
      await act(async () => { vi.advanceTimersByTime(20_000) })
      expect(childRun).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
