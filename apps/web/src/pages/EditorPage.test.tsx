// @vitest-environment happy-dom
import { ReactFlowProvider } from "@xyflow/react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Flow } from "@fl0/graph"
import { emptyFlow } from "../lib/draft.ts"
import { EditorPage } from "./EditorPage.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const flowNamed = (id: string): Flow => ({ ...emptyFlow(), id, name: id.toUpperCase() })
const list = [{ id: "a", name: "A" }, { id: "b", name: "B" }]

const flows = vi.fn(async () => list)
const flow = vi.fn(async (id: string) => ({ ok: true, flow: flowNamed(id) }))
// The adapters' output schemas, which the editor checks a Flow's references against.
const catalog = async () => ({ git: { ops: { pr: { type: "object", properties: { headSha: { type: "string" } } } }, triggers: {} } })
vi.mock("../lib/api.ts", () => ({ api: { flows: () => flows(), flow: (id: string) => flow(id), catalog: () => catalog() } }))

let saved: (flow: Flow) => void = () => {}
vi.mock("../components/SaveButton.tsx", () => ({
  SaveButton: (props: { onSaved(flow: Flow): void }) => {
    saved = props.onSaved
    return null
  },
}))
vi.mock("../components/VersionsView.tsx", () => ({ VersionsView: () => <div data-versions /> }))
vi.mock("../components/Inspector.tsx", () => ({ Inspector: () => null }))
vi.mock("../components/Palette.tsx", () => ({ Palette: () => null, NODE_DRAG_TYPE: "x" }))
// The canvas needs a real layout engine; what it is given is checked through the page around it.
vi.mock("@xyflow/react", async original => ({ ...(await original<typeof import("@xyflow/react")>()), ReactFlow: () => <div data-canvas />, Background: () => null, Controls: () => null, MiniMap: () => null }))

describe("EditorPage", () => {
  let host: HTMLElement
  let root: Root
  const onFlow = vi.fn<(id: string | undefined) => void>()

  async function show(flowId?: string) {
    await act(async () => root.render(
      <ReactFlowProvider><EditorPage flowId={flowId} onFlow={onFlow} nav={<b data-nav />} /></ReactFlowProvider>,
    ))
  }

  const picker = () => host.querySelector<HTMLSelectElement>("select[aria-label=Flow]")!
  const button = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent === text)!

  beforeEach(() => {
    host = document.createElement("div")
    root = createRoot(host)
    onFlow.mockClear()
    flow.mockClear()
    localStorage.clear()
  })
  afterEach(() => act(() => root.unmount()))

  it("reports a reference to a field the source's output schema doesn't declare", async () => {
    const reads: Flow = {
      ...flowNamed("a"),
      nodes: [
        { id: "start", label: "Start", x: 0, y: 0, join: "any", type: "trigger", source: "manual", config: {} },
        { id: "pr", label: "PR", x: 0, y: 0, join: "any", type: "store", adapter: "git", op: "pr", args: {} },
        { id: "say", label: "Say", x: 0, y: 0, join: "any", type: "script", cmd: ["echo", "{{nodes.pr.output.headSHA}}"] },
        { id: "end", label: "End", x: 0, y: 0, join: "any", type: "end" },
      // The schema fills in the rest when the page validates it.
      ] as Flow["nodes"],
      edges: [{ id: "s-p", from: "start", to: "pr" }, { id: "p-s", from: "pr", to: "say" }, { id: "s-e", from: "say", to: "end" }],
    }
    flow.mockResolvedValueOnce({ ok: true, flow: reads })
    await show("a")

    expect(host.textContent).toContain("nodes.say.cmd.1 nodes.pr.output has no \"headSHA\"; it has: headSha")
    const start = [...host.querySelectorAll("button")].find(b => b.textContent === "Start Run")!
    expect(start.disabled).toBe(true)
    expect(start.closest("[title]")?.getAttribute("title")).toMatch(/^Fix the Flow's \d+ issues? before starting a Run$/)
  })

  it("shows the tabs right after the brand", async () => {
    await show("a")
    expect(host.querySelector("header span")?.nextElementSibling?.hasAttribute("data-nav")).toBe(true)
  })

  it("opens the first Flow when the URL names none, and reports it", async () => {
    await show()
    expect(picker().value).toBe("a")
    expect(onFlow.mock.calls).toEqual([["a"]])
  })

  it("opens the Flow the URL names, not the first", async () => {
    await show("b")
    expect(picker().value).toBe("b")
    expect(flow.mock.calls.map(c => c[0])).toEqual(["b"])
  })

  it("opens the Flow last open when the URL names none, or the first when that one has gone", async () => {
    await show("b")
    act(() => root.unmount())
    root = createRoot(host)
    onFlow.mockClear()
    await show()
    expect(onFlow).toHaveBeenLastCalledWith("b")

    act(() => root.unmount())
    root = createRoot(host)
    localStorage.setItem("fl0.lastFlow", "gone")
    await show()
    expect(onFlow).toHaveBeenLastCalledWith("a")
  })

  it("follows the URL to another Flow, as on back and forward", async () => {
    await show("a")
    await show("b")
    expect(picker().value).toBe("b")
  })

  it("reports the Flow picked, without loading the one the URL still names", async () => {
    await show("a")
    flow.mockClear()
    await act(async () => {
      picker().value = "b"
      picker().dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(onFlow).toHaveBeenLastCalledWith("b")

    await show("b")
    expect(flow.mock.calls.map(c => c[0])).toEqual(["b"])
    expect(picker().value).toBe("b")
  })

  it("reports a new Flow as no Flow, then its id on the first save", async () => {
    await show("a")
    await act(async () => button("New Flow").click())
    expect(onFlow).toHaveBeenLastCalledWith(undefined)

    await show()
    expect(picker().value).toBe("")
    expect(flow).toHaveBeenCalledTimes(1)

    await act(async () => saved(flowNamed("fresh")))
    expect(onFlow).toHaveBeenLastCalledWith("fresh")
  })

  it("goes back to the canvas for a new Flow, and stays there once it is saved", async () => {
    await show("a")
    await act(async () => button("Versions").click())
    expect(host.querySelector("[data-versions]")).not.toBeNull()

    await act(async () => button("New Flow").click())
    await show()
    const onCanvas = () => {
      expect(host.querySelector("[data-versions]")).toBeNull()
      expect(button("Canvas").getAttribute("aria-pressed")).toBe("true")
      expect(button("Versions").getAttribute("aria-pressed")).toBe("false")
    }
    onCanvas()

    await act(async () => saved(flowNamed("fresh")))
    await show("fresh")
    onCanvas()
  })

  it("shows no Run over the canvas", async () => {
    await show("a")
    expect(host.querySelector("[aria-label^=Run]")).toBeNull()
    expect(host.querySelector(".steps")).toBeNull()
  })

  it("leaves the URL alone when the list of Flows arrives after the page was left", async () => {
    let arrive = (_: typeof list) => {}
    flows.mockImplementationOnce(() => new Promise(r => { arrive = r }))
    await show()
    await act(async () => root.unmount())
    await act(async () => arrive(list))
    expect(onFlow).not.toHaveBeenCalled()
    root = createRoot(host)
  })
})
