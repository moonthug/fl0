// @vitest-environment happy-dom
import { ReactFlowProvider } from "@xyflow/react"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Flow } from "@fl0/graph"
import type { LimitChange, LimitsInForce, RunFlow, SetLimitsResult } from "../lib/api.ts"
import { emptyFlow } from "../lib/draft.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { COMPACT_FIT, RunCanvas } from "./RunCanvas.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const runFlow = vi.fn<(id: string) => Promise<RunFlow>>()
const limits = vi.fn<(id: string) => Promise<LimitsInForce>>()
const setLimits = vi.fn<(id: string, change: LimitChange) => Promise<SetLimitsResult>>()
// Spied on, so a test can see the canvas fold the whole log again only after a retry.
const cut = vi.hoisted(() => ({ calls: 0 }))
vi.mock("../lib/runOverlay.ts", async importOriginal => {
  const real = await importOriginal<typeof import("../lib/runOverlay.ts")>()

  return { ...real, overlayAfterRetries: (...args: Parameters<typeof real.overlayAfterRetries>) => (cut.calls++, real.overlayAfterRetries(...args)) }
})
vi.mock("../lib/api.ts", () => ({
  api: {
    runFlow: (id: string) => runFlow(id),
    catalog: () => new Promise(() => {}),
    limits: (id: string) => limits(id),
    setLimits: (id: string, change: LimitChange) => setLimits(id, change),
  },
  socketUrl: (id: string) => `ws://test/ws/runs/${id}`,
}))

class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onclose?: () => void
  constructor(readonly url: string) { FakeSocket.all.push(this) }
  close() {}
  send(e: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify({ runId: "r1", seq: 0, at: "2026-12-17T10:00:00.000Z", ...e }) }) }
}

const flow: Flow = {
  ...emptyFlow(),
  id: "f",
  nodes: [
    { id: "plan", type: "script", label: "Plan it", cmd: ["true"], x: 0, y: 0 },
    { id: "build", type: "script", label: "Build it", cmd: ["true"], x: 300, y: 0 },
    { id: "ship", type: "script", label: "Ship it", cmd: ["true"], x: 600, y: 0 },
  ] as Flow["nodes"],
  edges: [
    { id: "plan-build", from: "plan", to: "build", points: [{ x: 250, y: 80 }] },
    { id: "build-ship", from: "build", to: "ship" },
  ] as Flow["edges"],
}

const run: RunSummary = { id: "r1", flowId: "f", flowVersion: 3, status: "running", startedAt: "2026-12-17T10:00:00.000Z", subject: "FL0-35 Live run overlay" }

let host: HTMLDivElement
let unmount = () => {}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] })
  vi.stubGlobal("WebSocket", FakeSocket)
  FakeSocket.all = []
  runFlow.mockReset()
  limits.mockReset().mockReturnValue(new Promise(() => {}))
  setLimits.mockReset()
})
afterEach(() => {
  unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function mount(props: Partial<Parameters<typeof RunCanvas>[0]> = {}) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<ReactFlowProvider><RunCanvas run={run} {...props} /></ReactFlowProvider>))
  unmount = () => { act(() => root.unmount()); host.remove() }
}

// The Run so far: plan finished, build failed once and is running again; ship not reached.
function replay() {
  const socket = FakeSocket.all[0]!
  act(() => {
    socket.send({ kind: "run.started" })
    socket.send({ kind: "node.started", nodeId: "plan" })
    socket.send({ kind: "node.log", nodeId: "plan", entry: { kind: "output", stream: "stdout", text: "planned" } })
    socket.send({ kind: "node.finished", nodeId: "plan", costUsd: 0.5 })
    socket.send({ kind: "edge.taken", edgeId: "plan-build", traversal: 1 })
    socket.send({ kind: "node.started", nodeId: "build" })
    socket.send({ kind: "node.log", nodeId: "build", entry: { kind: "output", stream: "stderr", text: "first try" } })
    socket.send({ kind: "node.retrying", nodeId: "build", reason: "tests red" })
    socket.send({ kind: "node.started", nodeId: "build" })
    socket.send({ kind: "node.log", nodeId: "build", entry: { kind: "output", stream: "stdout", text: "second try" } })
    vi.advanceTimersByTime(20)
  })
}

const node = (id: string) => host.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!
const log = () => host.querySelector<HTMLElement>('aside[aria-label="Node log"]')
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })) })

describe("RunCanvas", () => {
  const retry = () => host.querySelector('aside[aria-label="Run"] button[title="Retry this Run"]')
  const ending = (...events: Record<string, unknown>[]) => act(() => {
    for (const e of events) FakeSocket.all[0]!.send(e)
    vi.advanceTimersByTime(20)
  })

  it("draws the streamed overlay as it is until the Run is retried, then cuts the log", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount()
    cut.calls = 0
    replay()
    ending({ kind: "node.failed", nodeId: "build", reason: "tests red" }, { kind: "run.finished", status: "failed" })
    expect(cut.calls).toBe(0)

    ending({ kind: "run.retried", from: "plan", by: "alex" })
    expect(cut.calls).toBeGreaterThan(0)
    expect(node("build").textContent).not.toContain("failed")
  })

  it("has Retry in the Run panel once the Run has failed, even when the list still says it is running", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount({ run: { ...run, status: "running" } })
    replay()
    expect(retry()).toBeNull()

    ending({ kind: "node.failed", nodeId: "build", reason: "tests red" }, { kind: "run.finished", status: "failed" })
    expect(retry()).not.toBeNull()
  })

  it.each(["stuck", "stopped"])("has Retry in the Run panel for a Run that is %s", async status => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount({ run: { ...run, status } })
    replay()
    ending({ kind: "run.finished", status })

    expect(retry()).not.toBeNull()
  })

  it("has no Retry for a Run that is running, waiting or succeeded", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount({ run: { ...run, status: "failed" } })
    replay()
    expect(retry()).toBeNull()

    ending({ kind: "node.waiting", nodeId: "build", until: "2026-12-18T10:00:00.000Z" }, { kind: "run.waiting" })
    expect(retry()).toBeNull()

    ending({ kind: "node.answered", nodeId: "build" }, { kind: "node.finished", nodeId: "build", costUsd: 0 }, { kind: "run.finished", status: "succeeded" })
    expect(retry()).toBeNull()
  })

  it("has a Stop button beside the Run's status while it goes, naming the Flow, and none once it has finished", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount()
    replay()
    const stop = () => host.querySelector('aside[aria-label="Run"] button[aria-label="Stop"]')

    await click(stop()!)
    expect(host.querySelector("dialog")!.textContent).toContain(`Stop this Run of ${flow.name}?`)
    expect(host.querySelector("dialog")!.textContent).toContain("It has spent $0.50")

    act(() => {
      FakeSocket.all[0]!.send({ kind: "run.finished", status: "succeeded" })
      vi.advanceTimersByTime(20)
    })
    expect(stop()).toBeNull()
  })

  it("links the Run to its Logs, filtered to the Run alone, whatever has failed", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount()
    replay()
    const logs = () => host.querySelector('aside[aria-label="Run"] a[aria-label="Logs"]')!

    expect(logs().getAttribute("href")).toBe(`#/logs?run=${run.id}`)
    act(() => {
      FakeSocket.all[0]!.send({ kind: "node.failed", nodeId: "build", reason: "tests red" })
      vi.advanceTimersByTime(20)
    })
    expect(logs().getAttribute("href")).toBe(`#/logs?run=${run.id}`)
  })

  it("links each failed Node, from its log, to its own line in the Logs page, and no other Node", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount()
    replay()
    act(() => {
      FakeSocket.all[0]!.send({ kind: "node.failed", nodeId: "build", reason: "tests red" })
      FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "ship" })
      FakeSocket.all[0]!.send({ kind: "node.failed", nodeId: "ship", reason: "no access" })
      vi.advanceTimersByTime(20)
    })
    const open = () => log()?.querySelector<HTMLAnchorElement>('a[aria-label="Open in Logs"]')

    click(node("ship"))
    expect(open()?.getAttribute("href")).toBe(`#/logs?run=${run.id}&node=ship`)
    expect(log()?.textContent).toContain("this Node's line, filtered to this Run")
    click(node("build"))
    expect(open()?.getAttribute("href")).toBe(`#/logs?run=${run.id}&node=build`)
    click(node("plan"))
    expect(open()).toBeNull()
  })

  it("shows a spinner while the Flow loads, then one line if it can't be loaded", async () => {
    let fail = (_: Error) => {}
    runFlow.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    await mount()

    expect(host.querySelector(".loading-spinner")).not.toBeNull()
    expect(runFlow).toHaveBeenCalledWith("r1")

    await act(async () => fail(new Error("/api/runs/r1/flow: 404")))
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not load this Run's Flow: /api/runs/r1/flow: 404")
    expect(host.querySelector(".react-flow")).toBeNull()
  })

  it("draws the Run on its Flow, with the Run's progress beside it", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount()
    replay()

    expect(FakeSocket.all.map(s => s.url)).toEqual(["ws://test/ws/runs/r1"])
    expect(node("plan").textContent).toContain("finished")
    expect(node("build").textContent).toContain("running")
    expect(host.querySelector('aside[aria-label="Run"] h2')?.textContent).toBe("FL0-35 Live run overlay")
    expect([...host.querySelectorAll('aside[aria-label="Run"] li')].map(li => li.textContent)).toEqual(["Plan it", "Build it", "Build it"])
    expect(host.querySelector(".badge-warning.absolute")).toBeNull()
  })

  it("offers nothing that changes the Flow", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount()
    replay()

    const nodes = [...host.querySelectorAll(".react-flow__node")]
    expect(nodes.length).toBeGreaterThan(0)
    expect(nodes.some(n => n.classList.contains("draggable") || n.classList.contains("selectable"))).toBe(false)
    expect(host.querySelector(".react-flow__controls-interactive")).toBeNull()

    // happy-dom lays nothing out, so no edge is drawn here; the bend handles are checked in the browser.
    expect(host.querySelector('[aria-label="Add a bend point"], [aria-label="Bend point"]')).toBeNull()
    expect(host.querySelector("input, select, textarea")).toBeNull()
  })

  it("opens a clicked Node's log for this Run, newest attempt first, and closes it", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount()
    replay()
    expect(log()).toBeNull()

    click(node("build"))
    expect(log()?.querySelector("h2")?.textContent).toBe("Build it")
    expect(log()?.querySelector("h2 + .badge")?.textContent).toBe("running")
    // Running is the pip's dark grey, not the agent's blue.
    expect(log()?.querySelector("h2 + .badge")?.className).toContain("badge-neutral")
    expect(log()?.querySelector("h2 + .badge")?.className).not.toContain("badge-info")
    expect(log()?.textContent).toContain("second try")
    expect(log()?.textContent).not.toContain("first try")
    expect(node("build").classList.contains("selected")).toBe(true)

    click(log()!.querySelector('[aria-label="Attempt"] button')!)
    expect(log()?.textContent).toContain("first try")
    expect(log()?.textContent).not.toContain("second try")

    click(log()!.querySelector('button[aria-label="Close"]')!)
    expect(log()).toBeNull()
  })

  it("picks a Node from its row in the Run panel, and closes the log on a click on the pane", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount()
    replay()

    click(host.querySelector('aside[aria-label="Run"] li button')!)
    expect(log()?.querySelector("h2")?.textContent).toBe("Plan it")
    expect(log()?.textContent).toContain("planned")

    click(host.querySelector(".react-flow__pane")!)
    expect(log()).toBeNull()
  })

  it("says so when the Run never reached the Node", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount()
    replay()

    click(node("ship"))
    expect(log()?.querySelector("h2")?.textContent).toBe("Ship it")
    expect(log()?.textContent).toContain("Not reached in this Run.")
  })

  it("warns when the Flow shown is not the version that ran", async () => {
    runFlow.mockResolvedValue({ flow, exact: false })
    await mount()

    expect(host.querySelector(".badge-warning.absolute")?.textContent).toBe("v3 not kept · showing the current Flow")
  })

  it("follows a viewport it is given and, compact, shows only the canvas", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount({ compact: true, viewport: { x: 10, y: 20, zoom: 0.5 }, onViewportChange: () => {} })
    await act(async () => {})

    expect(host.querySelector<HTMLElement>(".react-flow__viewport")?.style.transform).toBe("translate(10px,20px) scale(0.5)")
    expect(host.querySelector("aside")).toBeNull()
    expect(host.querySelector(".react-flow__minimap")).toBeNull()
  })

  it("fits a compact canvas with room around the Flow, so no Node touches a pane's edge", () => {
    // xyflow reads a bare number as pixels, floored, so 0.15 would be no room at all.
    expect(COMPACT_FIT.padding).toMatch(/^\d+%$/)
    expect(parseFloat(COMPACT_FIT.padding)).toBeGreaterThanOrEqual(8)
  })

  describe("a picked Node's limits", () => {
    const own = { budgetUsd: 2, maxAttempts: 5, flow: { budgetUsd: 2, maxAttempts: 5 } }
    const inForce: LimitsInForce = { runId: "r1", spentUsd: 0.5, budget: { usd: 13, flowUsd: 13 }, nodes: { build: own, plan: own } }
    const attempts = () => log()!.querySelector<HTMLInputElement>('input[aria-label="Attempts"]')!
    const type = (input: HTMLInputElement, value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })

    it("shows the picked Node's limits in a going Run, and Apply posts them for that Node", async () => {
      limits.mockResolvedValue(inForce)
      setLimits.mockResolvedValue({ kind: "applied", limits: inForce })
      runFlow.mockResolvedValue({ flow, exact: true })
      await mount()
      replay()
      await act(async () => {})

      click(node("build"))
      expect(log()?.querySelector('[aria-label="Limits"]')?.textContent).toContain("attempt 2 of 5")
      type(attempts(), "6")
      await act(async () => { [...log()!.querySelectorAll("button")].find(b => b.textContent === "Apply to this Run")!.click() })
      expect(setLimits).toHaveBeenCalledWith("r1", { nodes: { build: { maxAttempts: 6 } } })
    })

    it("checks a Node's budget against its current attempt, as the budget caps each attempt and not their total", async () => {
      limits.mockResolvedValue(inForce)
      setLimits.mockResolvedValue({ kind: "applied", limits: inForce })
      runFlow.mockResolvedValue({ flow, exact: true })
      await mount()
      const socket = FakeSocket.all[0]!
      act(() => {
        socket.send({ kind: "run.started" })
        socket.send({ kind: "node.started", nodeId: "build" })
        socket.send({ kind: "node.failed", nodeId: "build", reason: "tests red", costUsd: 2 })
        socket.send({ kind: "node.started", nodeId: "build" })
        socket.send({ kind: "node.failed", nodeId: "build", reason: "tests red", costUsd: 2 })
        socket.send({ kind: "node.started", nodeId: "build" })
        vi.advanceTimersByTime(20)
      })
      await act(async () => {})

      click(node("build"))
      type(log()!.querySelector<HTMLInputElement>('input[aria-label="Node budget"]')!, "3")
      expect(log()!.querySelector('[role="alert"]')).toBeNull()
      await act(async () => { [...log()!.querySelectorAll("button")].find(b => b.textContent === "Apply to this Run")!.click() })
      expect(setLimits).toHaveBeenCalledWith("r1", { nodes: { build: { budgetUsd: 3 } } })
    })

    it("counts the attempts of a looped Node's current pass, as the engine counts them again on each pass", async () => {
      const three = { budgetUsd: 2, maxAttempts: 3, flow: { budgetUsd: 2, maxAttempts: 3 } }
      limits.mockResolvedValue({ ...inForce, nodes: { build: three, plan: three } })
      setLimits.mockResolvedValue({ kind: "applied", limits: inForce })
      runFlow.mockResolvedValue({ flow, exact: true })
      await mount()
      const socket = FakeSocket.all[0]!
      act(() => {
        socket.send({ kind: "run.started" })
        socket.send({ kind: "node.started", nodeId: "build" })
        socket.send({ kind: "node.finished", nodeId: "build", costUsd: 1 })
        socket.send({ kind: "node.started", nodeId: "build" })
        vi.advanceTimersByTime(20)
      })
      await act(async () => {})

      click(node("build"))
      expect(log()?.querySelector('[aria-label="Limits"]')?.textContent).toContain("attempt 1 of 3")
      type(attempts(), "1")
      expect(log()!.querySelector('[role="alert"]')).toBeNull()
      await act(async () => { [...log()!.querySelectorAll("button")].find(b => b.textContent === "Apply to this Run")!.click() })
      expect(setLimits).toHaveBeenCalledWith("r1", { nodes: { build: { maxAttempts: 1 } } })
    })

    it("keeps a paid retry's cost in the Node's spend once its next attempt starts", async () => {
      limits.mockResolvedValue(inForce)
      runFlow.mockResolvedValue({ flow, exact: true })
      await mount()
      const socket = FakeSocket.all[0]!
      act(() => {
        socket.send({ kind: "run.started" })
        socket.send({ kind: "node.started", nodeId: "build" })
        socket.send({ kind: "node.retrying", nodeId: "build", reason: "tests red", costUsd: 1.5 })
        socket.send({ kind: "node.started", nodeId: "build" })
        vi.advanceTimersByTime(20)
      })
      await act(async () => {})

      click(node("build"))
      const card = log()!.querySelector('[aria-label="Limits"]')!.textContent
      expect(card).toContain("$0 this attempt")
      expect(card).toContain("$1.50 in all")
    })

    it("starts afresh on another Node, so a value typed for one is never posted for the next", async () => {
      limits.mockResolvedValue(inForce)
      runFlow.mockResolvedValue({ flow, exact: true })
      await mount()
      replay()
      await act(async () => {})

      click(node("build"))
      type(attempts(), "9")
      click(node("plan"))
      expect(log()?.querySelector("h2")?.textContent).toBe("Plan it")
      expect(attempts().value).toBe("5")
    })
  })
})
