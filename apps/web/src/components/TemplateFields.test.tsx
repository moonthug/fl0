// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { closeCompletion, currentCompletions, startCompletion } from "@codemirror/autocomplete"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Flow, NODE_TYPES, TEMPLATE_FIELDS, WORKSPACE_TEMPLATE_FIELDS, type NodeType } from "@fl0/graph"
import { useFlowDraft, type FlowDraft } from "../lib/draft.ts"
import { Inspector, type Selection } from "./Inspector.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../lib/api.ts", () => ({
  api: {
    catalog: async () => ({}), skills: async () => [], runs: async () => [], flows: async () => [],
    channels: async () => ({ ui: {}, chat: { properties: { room: { type: "string" } } } }),
  },
}))

const at = { label: "N", x: 0, y: 0 }
const MISSING = "{{nodes.missing.output}}"
const list = { type: "object", properties: { issues: { type: "array", items: { type: "object", properties: { key: { type: "string" } } } } } }

// One node of each type, every template field of it naming a node that isn't there.
const flow = Flow.parse({
  id: "all", name: "All", version: 1, policy: { budgetUsd: 1 }, workspace: { type: "worktree", branch: "run/{{run.id}}", base: "{{trigger.base}}" },
  nodes: [
    { id: "trigger", type: "trigger", source: "manual", ...at },
    { id: "agent", type: "agent", prompt: MISSING, model: MISSING, output: list, ...at },
    { id: "script", type: "script", shell: "sh", script: MISSING, ...at },
    { id: "script-cmd", type: "script", cmd: [MISSING], ...at },
    { id: "gate", type: "gate", shell: "bash", script: MISSING, ...at },
    { id: "gate-cmd", type: "gate", cmd: [MISSING], ...at },
    { id: "decision", type: "decision", mode: "judge", rubric: MISSING, ...at },
    { id: "store", type: "store", adapter: "a", op: "b", args: { key: MISSING }, ...at },
    { id: "human", type: "human", question: MISSING, channels: [{ type: "chat", room: MISSING }], options: { kind: "choice", choices: [MISSING] }, timeoutMin: 1, ...at },
    { id: "subflow", type: "subflow", flow: "child", each: "nodes.agent.output.issues", input: { path: MISSING }, ...at },
    { id: "once", type: "subflow", flow: "child", input: { path: "{{item}}" }, ...at },
    { id: "end", type: "end", reason: MISSING, ...at },
  ],
  edges: [{ id: "a", from: { node: "trigger", port: "out" }, to: { node: "agent", port: "in" } }, { id: "b", from: { node: "agent", port: "out" }, to: { node: "subflow", port: "in" } }],
})

let draft: FlowDraft
let unmount = () => {}
afterEach(() => unmount())

function Harness({ selection }: { selection?: Selection }) {
  draft = useFlowDraft(flow)
  const noop = () => {}

  return <Inspector flow={draft.flow} issues={[]} selection={selection} flowIds={["child"]} updateFlow={draft.updateFlow} updateNode={draft.updateNode} updateEdge={draft.updateEdge} onSelect={noop} onClose={noop} />
}

async function render(id?: string) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<Harness selection={id === undefined ? undefined : { kind: "node", id }} />))
  unmount = () => {
    act(() => root.unmount())
    host.remove()
  }

  return host
}

const editorAt = (host: HTMLElement, label: string) => EditorView.findFromDOM(host.querySelector<HTMLElement>(`.cm-content[aria-label="${label}"]`)!)!
const pause = () => new Promise(resolve => setTimeout(resolve, 150))
const marksIn = (view: EditorView) => [...view.dom.querySelectorAll(".cm-template")].map(m => [m.textContent, m.classList.contains("cm-template-unknown")])

// Typed a character at a time, as a person does, in a box emptied first.
async function suggestions(view: EditorView, text: string) {
  await act(async () => {
    closeCompletion(view)
    view.dispatch({ changes: { from: 0, to: view.state.doc.length } })
    for (const char of text) {
      const { head } = view.state.selection.main
      view.dispatch({ changes: { from: head, insert: char }, selection: { anchor: head + 1 }, userEvent: "input.type" })
    }
    await pause()
  })

  return currentCompletions(view.state).map(c => c.label).sort()
}

// The label of the box that edits each template field of a node.
const BOXES: { [T in NodeType]: Record<(typeof TEMPLATE_FIELDS)[T][number], string> } = {
  trigger: {},
  agent: { prompt: "Prompt", model: "Model (custom)" },
  script: { script: "Script", cmd: "Program" },
  gate: { script: "Script", cmd: "Program" },
  decision: { rubric: "Rubric" },
  store: { args: "Value 1" },
  human: { question: "Question", options: "Options", channels: "Room" },
  subflow: { input: "Input path" },
  end: { reason: "Reason" },
}
// A command is a shell and script or a cmd, never both, so its cmd is on a node of its own.
const fields = NODE_TYPES.flatMap(type => TEMPLATE_FIELDS[type].map((field): [string, string, string] => [field === "cmd" ? `${type}-cmd` : type, field, (BOXES[type] as Record<string, string>)[field]!]))

describe("every field the engine fills in", () => {
  it.each(fields)("marks a missing node in a %s's %s", async (type, _, label) => {
    const host = await render(type)

    expect(marksIn(editorAt(host, label))).toEqual([[MISSING, true]])
  })

  it("covers the workspace's too", async () => {
    expect(WORKSPACE_TEMPLATE_FIELDS).toEqual(["branch", "base"])
    expect(marksIn(editorAt(await render(), "Base"))).toEqual([["{{trigger.base}}", false]])
    unmount()
    expect(marksIn(editorAt(await render(), "Branch"))).toEqual([["{{run.id}}", false]])
  })
})

describe("the worktree's Branch", () => {
  it("suggests the trigger and the run's id, never a node", async () => {
    const view = editorAt(await render(), "Branch")

    expect(await suggestions(view, "{{")).toEqual(["run", "trigger"])
    expect(await suggestions(view, "{{run.")).toEqual(["id"])
    expect(await suggestions(view, "{{nodes.")).toEqual([])
  })

  it("marks a node's output, even a real one, and the run's branch as unknown", async () => {
    const view = editorAt(await render(), "Branch")
    await suggestions(view, "{{nodes.agent.output}}/{{run.branch}}/{{trigger.key}}")

    expect(marksIn(view).map(([, unknown]) => unknown)).toEqual([true, true, false])
    expect(view.dom.querySelector(".cm-template-unknown")!.getAttribute("title")).toContain("before any node runs")
  })
})

describe("the worktree's Base", () => {
  it("is kept when the branch is edited, and the branch when it is", async () => {
    const host = await render()
    await suggestions(editorAt(host, "Branch"), "run/x")
    expect(draft.flow.workspace).toEqual({ type: "worktree", branch: "run/x", base: "{{trigger.base}}" })

    await suggestions(editorAt(host, "Base"), "next")
    expect(draft.flow.workspace).toEqual({ type: "worktree", branch: "run/x", base: "next" })
  })

  it("is left out of the Flow once emptied", async () => {
    await suggestions(editorAt(await render(), "Base"), "")
    expect(draft.flow.workspace).toEqual({ type: "worktree", branch: "run/{{run.id}}" })
  })
})

describe("a Subflow's input", () => {
  it("offers the item, its fields and its index when it runs once for each", async () => {
    const view = editorAt(await render("subflow"), "Input path")

    expect(await suggestions(view, "{{")).toEqual(["index", "item", "nodes", "run", "trigger"])
    expect(await suggestions(view, "{{item.")).toEqual(["key"])
    await suggestions(view, "{{item.key}} {{index}}")
    expect(marksIn(view)).toEqual([["{{item.key}}", false], ["{{index}}", false]])
  })

  it("marks the item as unknown without each", async () => {
    expect(marksIn(editorAt(await render("once"), "Input path"))).toEqual([["{{item}}", true]])
  })

  it("offers whole templates when asked outside one", async () => {
    const view = editorAt(await render("subflow"), "Input path")
    await suggestions(view, "")
    act(() => view.focus())
    await act(async () => {
      startCompletion(view)
      await pause()
    })

    expect(currentCompletions(view.state).map(c => c.label)).toContain("{{index")
  })

  it("commits an edit through the draft, which undo takes back", async () => {
    const view = editorAt(await render("subflow"), "Input path")
    const input = () => (draft.flow.nodes.find(n => n.id === "subflow") as { input?: Record<string, string> }).input
    await suggestions(view, "{{item.key}}")
    expect(input()).toEqual({ path: "{{item.key}}" })

    await act(async () => draft.undo())
    expect(input()).toEqual({ path: MISSING })
    expect(view.state.doc.toString()).toBe(MISSING)
  })
})
