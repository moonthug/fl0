// @vitest-environment happy-dom
import { ReactFlowProvider } from "@xyflow/react"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Flow } from "@fl0/graph"
import type { RunFlow } from "../lib/api.ts"
import { emptyFlow } from "../lib/draft.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { COMPACT_FIT, RunCanvas } from "./RunCanvas.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const runFlow = vi.fn<(id: string) => Promise<RunFlow>>()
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
    { id: "plan-build", from: { node: "plan", port: "out" }, to: { node: "build", port: "in" }, points: [{ x: 250, y: 80 }] },
    { id: "build-ship", from: { node: "build", port: "out" }, to: { node: "ship", port: "in" } },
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

  it("draws the Run on its Flow, with no Run panel or Node log beside it", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    await mount()
    replay()

    expect(FakeSocket.all.map(s => s.url)).toEqual(["ws://test/ws/runs/r1"])
    expect(node("plan").textContent).toContain("finished")
    expect(node("build").textContent).toContain("running")
    expect(host.querySelector("aside")).toBeNull()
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

    // happy-dom lays nothing out, so no edge is drawn here; the handles on it are checked in the browser.
    expect(host.querySelector('[aria-label^="Move this line"]')).toBeNull()
    expect(host.querySelector("input, select, textarea")).toBeNull()
  })

  it("tells the page which Node was clicked, and opens no log of its own", async () => {
    runFlow.mockResolvedValue({ flow, exact: true })
    const picked = vi.fn()
    await mount({ onPickNode: picked })
    replay()

    click(node("build"))
    expect(picked).toHaveBeenCalledWith("build")
    expect(log()).toBeNull()
    click(host.querySelector(".react-flow__pane")!)
    expect(picked).toHaveBeenCalledTimes(1)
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

  it("draws the Flow's notes read-only, behind the Nodes, and a click on one picks nothing", async () => {
    runFlow.mockResolvedValue({ flow: { ...flow, notes: [{ id: "why", x: -40, y: -40, width: 700, height: 240, text: "## Why\n\n- builds twice" }] }, exact: true })
    const picked = vi.fn()
    await mount({ onPickNode: picked })
    replay()

    const note = node("note:why")
    expect(note.querySelector("h3")!.textContent).toBe("Why")
    expect(note.className).not.toContain("selectable")
    expect(note.className).not.toContain("draggable")
    click(note.querySelector("[data-note]")!)
    expect(picked).not.toHaveBeenCalled()
    expect(note.querySelector(".react-flow__resize-control")).toBeNull()
  })
})
