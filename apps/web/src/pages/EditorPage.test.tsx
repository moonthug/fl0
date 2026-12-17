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
vi.mock("../lib/api.ts", () => ({ api: { flows: () => flows(), flow: (id: string) => flow(id) } }))

let saved: (flow: Flow) => void = () => {}
vi.mock("../components/SaveButton.tsx", () => ({
  SaveButton: (props: { onSaved(flow: Flow): void }) => {
    saved = props.onSaved
    return null
  },
}))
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
  })
  afterEach(() => act(() => root.unmount()))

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
