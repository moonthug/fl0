// @vitest-environment happy-dom
import { ReactFlowProvider } from "@xyflow/react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Flow, FlowSuggestEvent, FlowSuggestRequest } from "@fl0/graph"
import { draftNode, emptyFlow } from "../lib/draft.ts"
import { EditorPage } from "../pages/EditorPage.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const open: Flow = { ...emptyFlow(), id: "a", name: "A", version: 3, nodes: [draftNode("trigger", "start")] }
const proposed: Flow = {
  ...emptyFlow(), id: "pr-tests", name: "PR tests",
  nodes: [draftNode("trigger", "pr"), draftNode("script", "test"), draftNode("end", "done")],
  edges: [{ id: "pr-test", from: { node: "pr", port: "out" }, to: { node: "test", port: "in" } }, { id: "test-done", from: { node: "test", port: "out" }, to: { node: "done", port: "in" } }],
}

// One stream per request, fed by the test: push events, then end it.
type Stream = { request: FlowSuggestRequest; signal?: AbortSignal; push(...e: FlowSuggestEvent[]): Promise<void> }
const streams: Stream[] = []

function suggestFlow(request: FlowSuggestRequest, signal?: AbortSignal): AsyncGenerator<FlowSuggestEvent> {
  const queue: FlowSuggestEvent[] = []
  let wake = () => {}
  streams.push({
    request, signal,
    push: async (...e) => act(async () => { queue.push(...e); wake() }),
  })

  return (async function* () {
    while (true) {
      while (queue.length) {
        const e = queue.shift()!
        yield e
        if (e.type === "done" || e.type === "error") return
      }
      if (signal?.aborted) throw new DOMException("aborted", "AbortError")
      await new Promise<void>(r => { wake = r; signal?.addEventListener("abort", () => r()) })
    }
  })()
}

vi.mock("../lib/api.ts", () => ({
  api: {
    flows: async () => [{ id: "a", name: "A" }],
    flow: async () => ({ ok: true, flow: open }),
    suggestFlow: (r: FlowSuggestRequest, s?: AbortSignal) => suggestFlow(r, s),
    catalog: async () => ({}),
  },
}))
vi.mock("./SaveButton.tsx", () => ({ SaveButton: () => null }))
vi.mock("./Inspector.tsx", () => ({ Inspector: () => <aside aria-label="Inspector" /> }))
vi.mock("./Palette.tsx", () => ({ Palette: () => null, NODE_DRAG_TYPE: "x" }))
vi.mock("@xyflow/react", async original => ({
  ...(await original<typeof import("@xyflow/react")>()),
  ReactFlow: ({ nodes }: { nodes: { id: string }[] }) => <div data-canvas={nodes.map(n => n.id).join(",")} />,
  Background: () => null, Controls: () => null, MiniMap: () => null,
}))

describe("FlowSuggestPanel on the editor", () => {
  let host: HTMLElement
  let root: Root

  const q = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)
  // The last match, so a stale card's buttons above don't shadow the live one's.
  const button = (text: string) => [...host.querySelectorAll("button")].findLast(b => b.textContent?.trim() === text || b.getAttribute("aria-label") === text)
  const click = (text: string) => act(async () => button(text)!.click())
  // The node ids on the canvas, without the run's own marker.
  const canvas = () => q("[data-canvas]")!.getAttribute("data-canvas")!.split(",").filter(id => id !== "run").join(",")
  const draftJson = () => JSON.parse(q("aside[aria-label='Draft JSON'] pre")!.textContent!) as Flow
  // Lets the preview's layout (a promise) settle.
  const settle = () => act(async () => { await new Promise(r => setTimeout(r, 50)) })
  // The preview shows once Tidy has laid the proposed Flow out, which a slow CI runner takes longer than one settle over.
  async function previewed() {
    for (let waited = 0; waited < 5000 && !q("[aria-label='Preview of the generated Flow']"); waited += 50) await settle()
  }

  async function type(text: string) {
    const box = q<HTMLTextAreaElement>("textarea[aria-label='Describe the Flow']")!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
      set.call(box, text)
      box.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await click("Send")
  }

  beforeEach(async () => {
    streams.length = 0
    localStorage.clear()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root.render(<ReactFlowProvider><EditorPage flowId="a" onFlow={() => {}} nav={null} /></ReactFlowProvider>))
    await click("JSON")
    await click("Generate")
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  it("takes the place of the inspector, which comes back on close", async () => {
    expect(q("aside[aria-label='Generate a Flow']")).not.toBeNull()
    expect(q("aside[aria-label=Inspector]")).toBeNull()

    await click("Close")
    expect(q("aside[aria-label=Inspector]")).not.toBeNull()
  })

  it("asks, answers a question with a choice, previews the Flow, and on Accept puts it in the draft as one undoable change", async () => {
    await click("Change A")
    await type("run the tests on each pull request")
    expect(streams[0]!.request).toMatchObject({ turns: [{ role: "user", text: "run the tests on each pull request" }], model: "claude-sonnet-5-5", flow: { id: "a" } })

    await streams[0]!.push({ type: "step", id: "read", label: "Reading the adapters", status: "running" })
    expect(host.textContent).toContain("Reading the adapters")
    await streams[0]!.push({ type: "question", id: "q1", text: "Which repo?", choices: ["acme/widgets", "Another"] }, { type: "done" })
    await click("acme/widgets")
    expect(streams[1]!.request.turns.at(-1)).toEqual({ role: "user", text: "acme/widgets" })

    await streams[1]!.push({ type: "flow", flow: proposed, issues: [], summary: "Runs the tests on each pull request" }, { type: "done" })
    await previewed()
    expect(q("[aria-label='Preview of the generated Flow']")).not.toBeNull()
    expect(canvas()).toBe("pr,test,done")
    expect(draftJson().nodes.map(n => n.id)).toEqual(["start"])

    await click("Accept")
    expect(canvas()).toBe("pr,test,done")
    expect(draftJson()).toMatchObject({ id: "a", version: 3, name: "PR tests" })
    expect(host.textContent).toContain("Unsaved")

    await click("Undo")
    expect(draftJson().nodes.map(n => n.id)).toEqual(["start"])
  })

  it("sends the proposal back when refining, and leaves the draft alone on Discard", async () => {
    await type("a Flow")
    expect(streams[0]!.request.flow).toBeUndefined()
    await streams[0]!.push({ type: "flow", flow: proposed, issues: [], summary: "Runs the tests" }, { type: "done" })
    await previewed()

    await click("Add a human approval")
    expect(streams[1]!.request.flow).toMatchObject({ id: "pr-tests" })
    await streams[1]!.push({ type: "flow", flow: { ...proposed, name: "PR tests v2" }, issues: [], summary: "With an approval" }, { type: "done" })
    await previewed()

    await click("Discard")
    expect(q("[aria-label='Preview of the generated Flow']")).toBeNull()
    expect(canvas()).toBe("start")
    expect(draftJson()).toMatchObject({ id: "a", name: "A" })
  })

  it("accepts a generated Flow as a new unsaved one", async () => {
    await click("New Flow")
    await type("a Flow")
    await streams.at(-1)!.push({ type: "flow", flow: proposed, issues: [], summary: "Runs the tests" }, { type: "done" })
    await previewed()
    await click("Accept")
    await settle()

    expect(draftJson()).toMatchObject({ id: "pr-tests", version: 0, name: "PR tests" })
    expect(host.textContent).toContain("Unsaved")
  })

  it("stops: the request is aborted and the exchange marked stopped", async () => {
    await type("a Flow")
    await click("Stop")

    expect(streams[0]!.signal?.aborted).toBe(true)
    expect(host.textContent).toContain("stopped")
    expect(button("Send")).toBeDefined()
  })

  it("shows an error with a retry that asks again", async () => {
    await type("a Flow")
    await streams[0]!.push({ type: "error", message: "Claude is busy" })
    expect(host.textContent).toContain("Claude is busy")

    await click("Retry")
    expect(streams).toHaveLength(2)
    expect(streams[1]!.request.turns.at(-1)).toEqual({ role: "user", text: "a Flow" })
  })
})
