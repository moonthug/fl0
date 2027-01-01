// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { ReactFlowProvider, type NodeProps } from "@xyflow/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { draftNode } from "../lib/draft.ts"
import type { StepNode } from "../lib/toFlow.ts"
import { NodeCard } from "./NodeCard.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CHILD_FLOW = { nodes: [{ id: "start", type: "trigger", label: "Start" }, { id: "build", type: "script", label: "Build" }, { id: "test", type: "script", label: "Test" }], edges: [{ id: "e", from: { node: "build", port: "out" }, to: { node: "test", port: "in" } }] }
vi.mock("../lib/api.ts", async orig => ({
  ...(await orig<typeof import("../lib/api.ts")>()),
  socketUrl: (id: string) => `ws://test/ws/runs/${id}`,
  api: { runFlow: async () => ({ exact: true, flow: CHILD_FLOW }), run: () => new Promise(() => {}), catalog: () => new Promise(() => {}) },
}))

class FakeSocket {
  static all: FakeSocket[] = []
  onmessage?: (m: { data: string }) => void
  onclose?: () => void
  closed = false
  constructor(readonly url: string) { FakeSocket.all.push(this) }
  close() { this.closed = true }
  send(e: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify({ runId: "c1", seq: 0, at: new Date().toISOString(), ...e }) }) }
}

let host: HTMLDivElement
let unmount = () => {}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] })
  vi.stubGlobal("WebSocket", FakeSocket)
  FakeSocket.all = []
})
afterEach(() => {
  unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("draws a running subflow's child step and a bar on its card on a Run, in place of 1/1, over the child's socket", async () => {
  const node = { ...draftNode("subflow"), label: "Fix lint" }
  const run = { status: { kind: "running" }, passes: 1, progress: { done: 0, total: 1, failed: 0, children: [{ index: 0, runId: "c1", status: "running" }] } }
  host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  await act(async () => root.render(<ReactFlowProvider><NodeCard {...({ id: node.id, data: { node, invalid: false, run }, selected: false } as unknown as NodeProps<StepNode>)} /></ReactFlowProvider>))
  unmount = () => { act(() => root.unmount()); host.remove() }

  expect(FakeSocket.all.map(s => s.url)).toEqual(["ws://test/ws/runs/c1"])
  act(() => { FakeSocket.all[0]!.send({ kind: "node.started", nodeId: "build" }); vi.advanceTimersToNextFrame() })
  await act(async () => {})

  expect(host.textContent).toContain("Build ·")
  expect(host.textContent).not.toContain("0/1")
  expect([...host.querySelectorAll("[data-bar] [data-part]")].map(p => p.getAttribute("data-part"))).toEqual(["running", "next"])
})
