// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { EditorView } from "@codemirror/view"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Flow, FlowNode, Issue, OutputCatalog } from "@fl0/graph"
import { emptyFlow } from "../lib/draft.ts"
import { Inspector } from "./Inspector.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const catalog: OutputCatalog = {
  github: {
    ops: { openPullRequest: { type: "object", properties: { number: { type: "number" } } }, closePullRequest: {}, comment: {} },
    triggers: {},
    opInputs: {
      openPullRequest: { type: "object", properties: { title: { type: "string" } } },
      closePullRequest: { type: "object", properties: { number: { type: "string" } }, required: ["number"] },
      comment: { type: "object", properties: { body: { type: "string" } } },
    },
  },
}

vi.mock("../lib/api.ts", () => ({
  api: { catalog: async () => catalog, skills: async () => [], channels: async () => ({ ui: {} }), runs: async () => [] },
}))

const start: FlowNode = { id: "start", type: "trigger", label: "Start", x: 0, y: 0, join: "any", source: "manual", config: {} }
const pr = { id: "pr", type: "store", label: "PR", x: 300, y: 0, join: "any", adapter: "github", op: "openPullRequest", args: { title: "x" } } as FlowNode
const flowWith = (node: FlowNode): Flow => ({
  ...emptyFlow(),
  nodes: [start, node],
  edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "pr", port: "in" } }],
} as Flow)

const updateNode = vi.fn()
const updateFlow = vi.fn()
let host: HTMLElement
let render: (flow: Flow, selected?: string, issues?: Issue[]) => Promise<void>
let unmount = () => {}
beforeEach(() => {
  updateNode.mockReset()
  updateFlow.mockReset()
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const noop = () => {}
  render = (flow, selected, issues = []) => act(async () => root.render(
    <Inspector flow={flow} issues={issues} selection={selected ? { kind: "node", id: selected } : undefined} flowIds={[]} updateFlow={updateFlow} updateNode={updateNode} updateEdge={noop} onSelect={noop} onClose={noop} />,
  ))
  unmount = () => {
    act(() => root.unmount())
    host.remove()
  }
})
afterEach(() => unmount())

const section = () => host.querySelector<HTMLDetailsElement>("details[data-testid=undo]")!
const opSelect = () => host.querySelector<HTMLSelectElement>("#field-undo-op")!
const options = (el: HTMLSelectElement) => [...el.options].map(o => o.value)
async function choose(el: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value)
    el.dispatchEvent(new Event("change", { bubbles: true }))
  })
}
const editorAt = (label: string) => EditorView.findFromDOM(host.querySelector<HTMLElement>(`.cm-content[aria-label="${label}"]`)!)!

describe("a store Node's undo", () => {
  it("starts folded, reading none, and marked optional", async () => {
    await render(flowWith(pr), "pr")

    expect(section().open).toBe(false)
    expect(section().querySelector("summary")!.textContent).toMatch(/↶ Undo.*none/)
    expect(section().querySelector("summary")!.textContent).toContain("optional")
    expect(section().textContent).toContain("Runs if the Run fails or is stopped after this Node.")
  })

  it("picks an op from the adapter's, and changes it", async () => {
    await render(flowWith(pr), "pr")
    expect(options(opSelect())).toEqual(["", "openPullRequest", "closePullRequest", "comment"])

    await choose(opSelect(), "closePullRequest")
    expect(updateNode).toHaveBeenLastCalledWith("pr", { undo: { op: "closePullRequest", args: {} } })

    await render(flowWith({ ...pr, undo: { op: "closePullRequest", args: { number: "1" } } } as FlowNode), "pr")
    expect(section().querySelector("summary")!.textContent).toContain("closePullRequest")
    await choose(opSelect(), "comment")
    expect(updateNode).toHaveBeenLastCalledWith("pr", { undo: { op: "comment", args: {} } })
  })

  it("edits the undo op's args with the template editor", async () => {
    await render(flowWith({ ...pr, undo: { op: "closePullRequest", args: {} } } as FlowNode), "pr")
    const view = editorAt("Number")

    await act(async () => view.dispatch({ changes: { from: 0, insert: "{{nodes.pr.output.number}}" } }))
    expect(updateNode).toHaveBeenLastCalledWith("pr", { undo: { op: "closePullRequest", args: { number: "{{nodes.pr.output.number}}" } } })
  })

  it("marks the Node's own output as a known reference in an undo arg", async () => {
    await render(flowWith({ ...pr, undo: { op: "closePullRequest", args: { number: "{{nodes.pr.output.number}} {{run.undone}}" } } } as FlowNode), "pr")
    const marks = [...editorAt("Number").dom.querySelectorAll(".cm-template")]

    expect(marks.map(m => m.classList.contains("cm-template-unknown"))).toEqual([false, false])
  })

  it("keeps the args of an undo op the catalog lacks in view and editable", async () => {
    await render(flowWith({ ...pr, undo: { op: "reopen", args: { number: "1" } } } as FlowNode), "pr")
    const key = section().querySelector<HTMLInputElement>("input[aria-label='Key 1']")!

    expect(key.value).toBe("number")
    await act(async () => EditorView.findFromDOM(section().querySelector<HTMLElement>(".cm-content[aria-label='Value 1']")!)!.dispatch({ changes: { from: 0, to: 1, insert: "2" } }))
    expect(updateNode).toHaveBeenLastCalledWith("pr", { undo: { op: "reopen", args: { number: "2" } } })
  })

  it("opens to show an issue with the undo, which folded would hide", async () => {
    const message = 'github has no op "reopen"; it has: openPullRequest, closePullRequest, comment'
    await render(flowWith({ ...pr, undo: { op: "reopen", args: {} } } as FlowNode), "pr", [{ path: "nodes.pr.undo.op", message }])

    expect(section().open).toBe(true)
    expect(section().querySelector("[role=alert]")!.textContent).toBe(message)
  })

  it("stays open once the issue that opened it is fixed, and once opened by hand", async () => {
    const node = { ...pr, undo: { op: "closePullRequest", args: { number: "{{" } } } as FlowNode
    await render(flowWith(node), "pr", [{ path: "nodes.pr.undo.args.number", message: "unknown reference" }])
    expect(section().open).toBe(true)

    await render(flowWith(node), "pr", [])
    expect(section().open).toBe(true)

    await render(flowWith(pr), "start")
    await render(flowWith(pr), "pr")
    expect(section().open).toBe(false)
    await act(async () => {
      section().open = true
      section().dispatchEvent(new Event("toggle"))
    })
    await render(flowWith(pr), "pr", [{ path: "nodes.pr.undo.op", message: "bad" }])
    await render(flowWith(pr), "pr", [])
    expect(section().open).toBe(true)
  })

  it("clears the undo", async () => {
    await render(flowWith({ ...pr, undo: { op: "closePullRequest", args: {} } } as FlowNode), "pr")
    await choose(opSelect(), "")
    expect(updateNode).toHaveBeenLastCalledWith("pr", { undo: undefined })

    await act(async () => host.querySelector<HTMLButtonElement>("button[aria-label='Clear undo']")!.click())
    expect(updateNode).toHaveBeenLastCalledWith("pr", { undo: undefined })
  })

  it("isn't offered on other Nodes", async () => {
    await render(flowWith(pr), "start")
    expect(section()).toBeNull()
  })
})

describe("the policy's undoOnFailure switch", () => {
  const toggle = () => host.querySelector<HTMLInputElement>("#field-undoOnFailure")!

  it("reads on when left out, and switches off and back on", async () => {
    const flow = flowWith(pr)
    await render(flow)
    expect(toggle().checked).toBe(true)

    await act(async () => toggle().click())
    expect(updateFlow).toHaveBeenLastCalledWith({ policy: { ...flow.policy, undoOnFailure: false } })

    await render({ ...flow, policy: { ...flow.policy, undoOnFailure: false } })
    expect(toggle().checked).toBe(false)
    await act(async () => toggle().click())
    expect(updateFlow).toHaveBeenLastCalledWith({ policy: { ...flow.policy, undoOnFailure: undefined } })
  })
})
