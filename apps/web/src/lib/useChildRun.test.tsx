// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { currentStep } from "./childRuns.ts"
import { innerChild, useChildRun, type ChildRunView } from "./useChildRun.ts"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const FLOW = { nodes: [{ id: "start", type: "trigger", label: "Start" }, { id: "lint", type: "script", label: "Lint" }], edges: [] }
const server = vi.hoisted(() => ({ flowFails: 0, flowWait: undefined as Promise<void> | undefined, runs: [] as string[], runFails: 0, flows: {} as Record<string, unknown> }))
vi.mock("./api.ts", () => ({
  socketUrl: (id: string) => `ws://test/ws/runs/${id}`,
  api: {
    runFlow: async (id: string) => {
      await server.flowWait
      if (server.flowFails > 0) { server.flowFails--; throw new Error("500") }
      return { exact: true, flow: server.flows[id] ?? FLOW }
    },
    // The server masks a Run read this way as it does its socket.
    run: async (id: string) => {
      server.runs.push(id)
      if (server.runFails > 0) { server.runFails--; throw new Error("500") }
      return { id, status: "failed", events: [
        { runId: id, seq: 1, at: "2027-01-01T10:00:00Z", kind: "node.started", nodeId: "lint" },
        { runId: id, seq: 2, at: "2027-01-01T10:00:01Z", kind: "node.log", nodeId: "lint", entry: { kind: "output", stream: "stdout", text: "token ***" } },
        { runId: id, seq: 3, at: "2027-01-01T10:00:02Z", kind: "node.failed", nodeId: "lint", reason: "exit 1" },
        { runId: id, seq: 4, at: "2027-01-01T10:00:02Z", kind: "run.finished", status: "failed" },
      ] }
    },
  },
}))

class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onclose?: () => void
  closed = false
  constructor(readonly url: string) { FakeSocket.all.push(this) }
  close() { this.closed = true }
  send(e: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify({ runId: "c1", seq: 0, at: "2027-01-01T10:00:00.000Z", ...e }) }) }
}

const seen: Record<string, ChildRunView> = {}
function Probe({ runId, on, ended = false, name = "a" }: { runId: string; on: boolean; ended?: boolean; name?: string }) {
  seen[name] = useChildRun(runId, on, ended)
  return null
}
const mount = () => {
  const root = createRoot(document.createElement("div"))
  return { render: (ui: React.ReactNode) => act(() => root.render(ui)), unmount: () => act(() => root.unmount()) }
}
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] })
  vi.stubGlobal("WebSocket", FakeSocket)
  FakeSocket.all = []
  server.flowFails = 0
  server.flowWait = undefined
  server.runs = []
  server.runFails = 0
  server.flows = {}
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("opens a running child's socket only while on and mounted, keeps lines as the server masked them, and closes it on unmount", async () => {
  const view = mount()
  view.render(<Probe runId="c1" on={false} />)
  expect(FakeSocket.all).toHaveLength(0)

  view.render(<Probe runId="c1" on />)
  await settle()
  expect(FakeSocket.all.map(s => s.url)).toEqual(["ws://test/ws/runs/c1"])
  act(() => {
    FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "lint" })
    FakeSocket.all[0]!.send({ kind: "node.log", nodeId: "lint", entry: { kind: "output", stream: "stdout", text: "token ***" } })
    vi.advanceTimersToNextFrame()
  })
  expect(seen.a!.steps).toMatchObject([{ label: "Lint", state: "running", lines: ["token ***"] }])

  view.unmount()
  await settle()
  expect(FakeSocket.all[0]!.closed).toBe(true)
})

it("shares one socket among everything showing the same child, and closes it when the last one goes", async () => {
  const note = mount()
  const panel = mount()
  note.render(<Probe runId="c2" on name="note" />)
  panel.render(<Probe runId="c2" on name="panel" />)
  await settle()
  expect(FakeSocket.all).toHaveLength(1)
  act(() => { FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "lint" }); vi.advanceTimersToNextFrame() })
  expect(seen.note!.steps).toHaveLength(1)
  expect(seen.note!.steps).toEqual(seen.panel!.steps)

  note.unmount()
  await settle()
  expect(FakeSocket.all[0]!.closed).toBe(false)
  panel.unmount()
  await settle()
  expect(FakeSocket.all[0]!.closed).toBe(true)
})

it("reads a finished child once over HTTP when it is opened, and opens no socket", async () => {
  const view = mount()
  view.render(<Probe runId="c3" on={false} ended />)
  await settle()
  expect(server.runs).toEqual([])

  view.render(<Probe runId="c3" on ended />)
  await settle()
  expect(FakeSocket.all).toHaveLength(0)
  expect(server.runs).toEqual(["c3"])
  expect(seen.a).toMatchObject({ status: "failed", steps: [{ label: "Lint", state: "failed", lines: ["token ***"] }] })
  view.unmount()
})

it("shows no steps until the child's Flow is known, so the trigger is never one, and reads the Flow again after a failure", async () => {
  server.flowFails = 2
  const view = mount()
  view.render(<Probe runId="c4" on />)
  await settle()
  act(() => {
    FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "start" })
    FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "lint" })
    vi.advanceTimersToNextFrame()
  })
  await settle()
  expect(seen.a!.steps).toEqual([])

  // The next Event asks for the Flow again.
  act(() => { FakeSocket.all[0]!.send({ kind: "node.log", nodeId: "lint", entry: { kind: "output", stream: "stdout", text: "x" } }); vi.advanceTimersToNextFrame() })
  await settle()
  expect(seen.a!.steps.map(s => s.nodeId)).toEqual(["lint"])
  view.unmount()
})

// A child Run whose Subflow step runs beside a script, each item of the Subflow a Run of its own.
const NESTED = { nodes: [{ id: "start", type: "trigger", label: "Start" }, { id: "fix", type: "subflow", label: "Fix" }, { id: "lint", type: "script", label: "Lint" }], edges: [] }
const socketOf = (runId: string) => FakeSocket.all.findLast(s => s.url.endsWith(`/${runId}`))!
const time = (s: number) => `2027-01-01T10:00:${String(s).padStart(2, "0")}.000Z`
const says = (s: number, text: string) => ({ kind: "node.log", nodeId: "lint", at: time(s), entry: { kind: "output", stream: "stdout", text } })
const item = (index: number, runId: string, status = "running") => ({ kind: "node.log", nodeId: "fix", at: time(0), entry: { kind: "child", index, total: 2, runId, status } })
const hear = async (runId: string, ...events: Record<string, unknown>[]) => {
  act(() => { events.forEach(e => socketOf(runId).send(e)); vi.advanceTimersToNextFrame() })
  await settle()
}

it("follows the newest line among a Subflow's items and the steps beside it, as it moves from one to another", async () => {
  server.flows = { outer: NESTED }
  const view = mount()
  view.render(<Probe runId="outer" on />)
  await settle()
  await hear("outer", { kind: "node.started", nodeId: "lint" }, { kind: "node.started", nodeId: "fix" }, item(0, "one"), item(1, "two"), says(1, "beside"))
  expect(currentStep(seen.a!.steps)?.label).toBe("Lint")

  await hear("one", { kind: "node.started", nodeId: "lint" }, says(2, "first item"))
  expect(innerChild(seen.a!)).toBe("one")
  await hear("two", { kind: "node.started", nodeId: "lint" }, says(3, "second item"))
  expect(innerChild(seen.a!)).toBe("two")
  await hear("one", says(4, "first again"))
  expect(innerChild(seen.a!)).toBe("one")
  await hear("outer", says(5, "beside again"))
  expect(innerChild(seen.a!)).toBeUndefined()
  expect(currentStep(seen.a!.steps)?.label).toBe("Lint")

  // A question inside an item comes before any line.
  await hear("two", { kind: "node.waiting", nodeId: "lint" })
  expect(innerChild(seen.a!)).toBe("two")

  const [one, two] = [socketOf("one"), socketOf("two")]
  await hear("outer", item(0, "one", "succeeded"))
  expect([one.closed, two.closed]).toEqual([true, false])
  view.unmount()
  await settle()
  await settle()
  expect(FakeSocket.all.every(s => s.closed)).toBe(true)
})

it("follows only the current attempt's child of a running Subflow step, not one from an earlier visit", async () => {
  server.flows = { outer: NESTED }
  const view = mount()
  view.render(<Probe runId="outer" on />)
  await settle()
  await hear("outer", { kind: "node.started", nodeId: "fix" }, item(0, "old"), { kind: "node.started", nodeId: "fix" })
  expect(innerChild(seen.a!)).toBeUndefined()
  await hear("outer", item(0, "new"))
  expect(innerChild(seen.a!)).toBe("new")
  view.unmount()
  await settle()
})

it("keeps a followed child's steps when it ends, with no second read of it", async () => {
  const view = mount()
  view.render(<Probe runId="c5" on />)
  await settle()
  act(() => {
    FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "lint" })
    FakeSocket.all[0]!.send({ kind: "node.finished", nodeId: "lint" })
    FakeSocket.all[0]!.send({ kind: "run.finished", status: "succeeded" })
    vi.advanceTimersToNextFrame()
    FakeSocket.all[0]!.onclose?.()
  })
  expect(seen.a!.steps).toMatchObject([{ label: "Lint", state: "finished" }])

  view.render(<Probe runId="c5" on ended />)
  expect(seen.a!.steps).toMatchObject([{ label: "Lint", state: "finished" }])
  await settle()
  expect(server.runs).toEqual([])
  expect(seen.a).toMatchObject({ status: "succeeded", steps: [{ label: "Lint", state: "finished" }] })
  view.unmount()
})

it("reads the child's Flow again while it is shown even when no Event comes", async () => {
  server.flowFails = 1
  const view = mount()
  view.render(<Probe runId="c6" on ended />)
  await settle()
  expect(seen.a!.steps).toEqual([])

  await act(async () => { vi.advanceTimersByTime(3000); await Promise.resolve(); await Promise.resolve() })
  expect(seen.a!.steps.map(s => s.nodeId)).toEqual(["lint"])
  view.unmount()
})

it("reads a finished child again while it is shown when the first read fails", async () => {
  server.runFails = 1
  const view = mount()
  view.render(<Probe runId="c7" on ended />)
  await settle()
  expect(server.runs).toEqual(["c7"])
  expect(seen.a!.steps).toEqual([])

  await act(async () => { vi.advanceTimersByTime(3000); await Promise.resolve(); await Promise.resolve() })
  expect(server.runs).toEqual(["c7", "c7"])
  expect(seen.a).toMatchObject({ status: "failed", steps: [{ label: "Lint", state: "failed" }] })

  view.unmount()
  await settle()
  await act(async () => { vi.advanceTimersByTime(10000) })
  expect(server.runs).toEqual(["c7", "c7"])
})

it("reads a child that ended while its socket was down over HTTP, and opens no new socket for it", async () => {
  const view = mount()
  view.render(<Probe runId="c8" on />)
  await settle()
  act(() => {
    FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "lint" })
    vi.advanceTimersToNextFrame()
    FakeSocket.all[0]!.onclose?.()
  })
  view.render(<Probe runId="c8" on ended />)
  await act(async () => { vi.advanceTimersByTime(1500); await Promise.resolve(); await Promise.resolve() })
  expect(FakeSocket.all).toHaveLength(1)
  expect(server.runs).toEqual(["c8"])
  expect(seen.a).toMatchObject({ status: "failed", steps: [{ label: "Lint", state: "failed" }] })
  view.unmount()
})

it("reads a child the parent says ended over HTTP when its open socket never sends the end, and closes that socket", async () => {
  const view = mount()
  view.render(<Probe runId="c9" on />)
  await settle()
  act(() => { FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "lint" }); vi.advanceTimersToNextFrame() })
  view.render(<Probe runId="c9" on ended />)
  await settle()
  expect(server.runs).toEqual([])

  await act(async () => { vi.advanceTimersByTime(1500); await Promise.resolve(); await Promise.resolve() })
  expect(FakeSocket.all[0]!.closed).toBe(true)
  expect(server.runs).toEqual(["c9"])
  expect(seen.a).toMatchObject({ status: "failed", steps: [{ label: "Lint", state: "failed" }] })
  view.unmount()
})

it("needs no HTTP read when the end comes over the socket soon after the parent says so", async () => {
  const view = mount()
  view.render(<Probe runId="c10" on />)
  await settle()
  view.render(<Probe runId="c10" on ended />)
  act(() => {
    FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "lint" })
    FakeSocket.all[0]!.send({ kind: "run.finished", status: "succeeded" })
    vi.advanceTimersToNextFrame()
  })
  await act(async () => { vi.advanceTimersByTime(1500); await Promise.resolve() })
  expect(server.runs).toEqual([])
  view.unmount()
})
