// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { currentCompletions, selectedCompletion, startCompletion } from "@codemirror/autocomplete"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Flow, type FlowEdge, type FlowNode } from "@fl0/graph"
import { useFlowDraft, type FlowDraft } from "../lib/draft.ts"
import { Inspector, type Selection } from "./Inspector.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../lib/api.ts", () => ({
  api: { catalog: async () => ({}), skills: async () => [], channels: async () => ({ ui: {} }), runs: async () => [], flows: async () => [] },
}))

const at = { x: 0, y: 0 }
// plan → pick → loop, with an edge from pick to loop that carries a `when`, and another branch, other → loop.
const flow = Flow.parse({
  id: "expr",
  name: "Expr",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { id: "plan", type: "agent", label: "Plan", prompt: "", output: { type: "object", properties: { files: { type: "number" }, items: { type: "array" } } }, ...at },
    { id: "pick", type: "decision", label: "Pick", mode: "expr", expr: "", ...at },
    { id: "loop", type: "subflow", label: "Loop", flow: "child", ...at },
    { id: "other", type: "script", label: "Other", cmd: ["true"], ...at },
  ],
  edges: [
    { id: "a", from: { node: "plan", port: "out" }, to: { node: "pick", port: "in" } },
    { id: "b", from: { node: "pick", port: "yes" }, to: { node: "loop", port: "in" }, when: "" },
    { id: "c", from: { node: "other", port: "out" }, to: { node: "loop", port: "in" } },
  ],
})

let draft: FlowDraft
let unmount = () => {}
afterEach(() => unmount())

function Harness({ selection }: { selection: Selection }) {
  draft = useFlowDraft(flow)
  const noop = () => {}

  return <Inspector flow={draft.flow} issues={[]} selection={selection} flowIds={["child"]} updateFlow={draft.updateFlow} updateNode={draft.updateNode} updateEdge={draft.updateEdge} onSelect={noop} onClose={noop} />
}

async function render(selection: Selection) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<Harness selection={selection} />))
  unmount = () => {
    act(() => root.unmount())
    host.remove()
  }

  return host
}

const editorOf = (host: HTMLElement, label: string) => {
  const content = host.querySelector<HTMLElement>(`.cm-content[aria-label="${label}"]`)

  return content && EditorView.findFromDOM(content)!
}

const setDoc = (view: EditorView, text: string) => act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }))
const pause = () => new Promise(resolve => setTimeout(resolve, 150))

describe("the expression editor", () => {
  it.each<[string, Selection, string, string]>([
    ["a Decision's Expression", { kind: "node", id: "pick" }, "Expression", "nodes.review.output.approved"],
    ["an edge's when", { kind: "edge", id: "b" }, "When (JSONata)", "output.approved = true"],
    ["a Subflow's each", { kind: "node", id: "loop" }, "Each", "nodes.list.output.issues"],
  ])("edits %s in a CodeMirror box that shows its own example and says it's JSONata", async (_, selection, label, example) => {
    const host = await render(selection)
    const view = editorOf(host, label)

    expect(view).toBeTruthy()
    expect(host.querySelector(`textarea#${view!.contentDOM.id}, input#${view!.contentDOM.id}`)).toBeNull()
    const hint = view!.dom.querySelector(".cm-placeholder")?.textContent
    expect(hint).toContain(example)
    expect(hint).toContain("JSONata")
    expect(hint).not.toContain("files > 10")
  })

  it("marks a real node's path as known, a missing node's as unknown, and nothing in strings or JSONata's own words", async () => {
    const host = await render({ kind: "node", id: "pick" })
    const view = editorOf(host, "Expression")!
    await setDoc(view, `nodes.plan.output.files > 1 and nodes.typo.output = "nodes.plan.output" and $count($x) > 0`)

    const marked = [...view.dom.querySelectorAll(".cm-template")].map(m => [m.textContent, m.classList.contains("cm-template-unknown")])
    expect(marked).toEqual([["nodes.plan.output.files", false], ["nodes.typo.output", true]])
    expect(view.dom.querySelector(".cm-template-unknown")!.getAttribute("title")).toBe("No node typo in this Flow, so this reads nothing")
  })

  it("suggests the Flow's node ids after nodes. and picks one without braces", async () => {
    const host = await render({ kind: "node", id: "pick" })
    const view = editorOf(host, "Expression")!
    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "nodes." }, selection: { anchor: 6 }, userEvent: "input.type" })
      await pause()
    })

    expect(currentCompletions(view.state).map(c => c.label)).toEqual(["plan"])

    await act(async () => {
      const picked = selectedCompletion(view.state)!
      ;(picked.apply as (v: EditorView, c: typeof picked, from: number, to: number) => void)(view, picked, 6, 6)
      await pause()
    })
    expect(view.state.doc.toString()).toBe("nodes.plan.")
    expect(currentCompletions(view.state).map(c => c.label)).toEqual(["output"])
  })

  it("offers the roots when asked, outside a string", async () => {
    const host = await render({ kind: "edge", id: "b" })
    const view = editorOf(host, "When (JSONata)")!
    act(() => view.focus())
    await act(async () => {
      startCompletion(view)
      await pause()
    })

    expect(currentCompletions(view.state).map(c => c.label).sort()).toEqual(["nodes", "output", "run", "trigger"])
  })

  it("reads output on an edge's when as its source's output: suggested, and marked as known", async () => {
    const host = await render({ kind: "edge", id: "a" })
    const view = editorOf(host, "When (JSONata)")!
    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "output." }, selection: { anchor: 7 }, userEvent: "input.type" })
      await pause()
    })
    expect(currentCompletions(view.state).map(c => c.label).sort()).toEqual(["files", "items"])

    await setDoc(view, "output.files > 1 and nodes . typo . output")
    const marked = [...view.dom.querySelectorAll(".cm-template")].map(m => [m.textContent, m.classList.contains("cm-template-unknown")])
    expect(marked).toEqual([["output.files", false], ["nodes . typo . output", true]])
  })

  it("leaves output alone in a Decision's Expression, where it reads nothing", async () => {
    const host = await render({ kind: "node", id: "pick" })
    const view = editorOf(host, "Expression")!
    await setDoc(view, "output.files > 1")

    expect(view.dom.querySelectorAll(".cm-template")).toHaveLength(0)
  })

  it("suggests on an edge's when the nodes its source can have run after, not another branch into its target", async () => {
    const host = await render({ kind: "edge", id: "b" })
    const view = editorOf(host, "When (JSONata)")!
    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "nodes." }, selection: { anchor: 6 }, userEvent: "input.type" })
      await pause()
    })

    expect(currentCompletions(view.state).map(c => c.label).sort()).toEqual(["pick", "plan"])
  })

  it.each<[string, Selection, string, (f: FlowDraft["flow"]) => unknown]>([
    ["Expression", { kind: "node", id: "pick" }, "Expression", f => (f.nodes.find(n => n.id === "pick") as FlowNode & { expr?: string }).expr],
    ["when", { kind: "edge", id: "b" }, "When (JSONata)", f => (f.edges.find(e => e.id === "b") as FlowEdge).when],
    ["each", { kind: "node", id: "loop" }, "Each", f => (f.nodes.find(n => n.id === "loop") as FlowNode & { each?: string }).each],
  ])("commits an edit to %s through the draft, which undo takes back", async (_, selection, label, read) => {
    const host = await render(selection)
    const view = editorOf(host, label)!
    const before = read(draft.flow)
    await setDoc(view, "nodes.plan.output.items")

    expect(read(draft.flow)).toBe("nodes.plan.output.items")

    await act(async () => draft.undo())
    expect(read(draft.flow)).toBe(before)
    expect(view.state.doc.toString()).toBe(before ?? "")
  })
})
