// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Flow, validateFlow, type Issue } from "@fl0/graph"
import type { FlowSummary } from "../lib/api.ts"
import { emptyFlow, useFlowDraft, type FlowDraft } from "../lib/draft.ts"
import type { Selection } from "./Inspector.tsx"
import { Inspector } from "./Inspector.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const summaries: FlowSummary[] = [
  { id: "ticket", name: "Ticket", ok: true, enabled: true, kind: "flow" },
  {
    id: "pr-review", name: "PR review", ok: true, enabled: true, kind: "subflow", version: 3,
    inputs: [{ key: "pr", type: "number", required: true, description: "The PR's number" }, { key: "dryRun", type: "boolean", required: false }],
    outputs: [{ key: "approved", type: "boolean", value: "{{trigger.pr}}" }],
  } as FlowSummary,
]

// A Flow without kind, which a subflow Node may still run until ours are converted (ADR 0031).
const plainChild = vi.hoisted(() => ({
  id: "ticket", name: "Ticket", version: 2, policy: { budgetUsd: 1 },
  nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0, inputs: [{ key: "key", type: "string", required: true }] }],
  edges: [],
}))

vi.mock("../lib/api.ts", () => ({
  api: { flow: async () => ({ ok: true, flow: plainChild }), catalog: async () => ({}), skills: async () => [], runs: async () => [], flows: async () => [], channels: async () => ({ ui: {} }), flowQueue: async () => ({ queue: null }) },
}))

const at = { label: "N", x: 0, y: 0 }
const parent = Flow.parse({
  id: "parent", name: "Parent", version: 1, policy: { budgetUsd: 1 },
  nodes: [{ id: "start", type: "trigger", source: "manual", ...at }, { id: "review", type: "subflow", label: "Review", flow: "pr-review", input: { dryRun: "true", stale: "x" }, x: 0, y: 0 }],
  edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "review", port: "in" } }],
})

let draft: FlowDraft
let host: HTMLElement
let unmount = () => {}
const onSelect = vi.fn<(s: Selection) => void>()
afterEach(() => { unmount(); onSelect.mockReset() })

function Harness({ flow, selection, issues, list = summaries }: { flow: Flow; selection?: Selection; issues: Issue[]; list?: FlowSummary[] }) {
  draft = useFlowDraft(flow)
  const noop = () => {}
  return <Inspector flow={draft.flow} issues={issues} selection={selection} flowIds={summaries.map(s => s.id)} flows={list} updateFlow={draft.updateFlow} updateNode={draft.updateNode} updateEdge={draft.updateEdge} onSelect={onSelect} onClose={noop} />
}

async function render(flow: Flow, selection?: Selection, issues: Issue[] = [], list = summaries) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<Harness flow={flow} selection={selection} issues={issues} list={list} />))
  await act(async () => new Promise(r => setTimeout(r, 0)))
  unmount = () => { act(() => root.unmount()); host.remove() }
}

const el = <T extends HTMLElement>(label: string) => host.querySelector<T>(`[aria-label="${label}"]`)!
const click = (label: string) => act(async () => el(label).click())
const setValue = (label: string, value: string) => act(async () => {
  const target = el<HTMLInputElement | HTMLSelectElement>(label)
  const proto = target instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(target, value)
  target.dispatchEvent(new Event(target instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }))
})

describe("the Flow panel of a Subflow", () => {
  it("switches the Kind between Flow and Subflow", async () => {
    await render(emptyFlow())
    expect(host.querySelector("[data-outputs]")).toBeNull()
    await click("Subflow")
    expect(draft.flow).toMatchObject({ kind: "subflow", outputs: [] })
    expect(host.querySelector("[data-outputs]")).not.toBeNull()
    await click("Add output")
    await click("Flow")
    expect(draft.flow).not.toHaveProperty("kind")
    expect(draft.flow).not.toHaveProperty("outputs")
    const result = validateFlow(draft.flow)
    expect(result.ok ? [] : result.issues.filter(i => i.path.startsWith("outputs") || i.path === "kind")).toEqual([])
  })

  it("keeps the outputs through a switch to Flow and back", async () => {
    await render(emptyFlow([], "subflow"))
    await click("Add output")
    const outputs = draft.flow.outputs
    expect(outputs).toHaveLength(1)
    await click("Flow")
    expect(draft.flow).not.toHaveProperty("outputs")
    await click("Subflow")
    expect(draft.flow.outputs).toEqual(outputs)
  })

  it("never brings back outputs that were all removed, nor ones set aside in another draft", async () => {
    await render(emptyFlow([], "subflow"))
    await click("Add output")
    await click("Flow")
    await click("Subflow")
    await act(async () => host.querySelector<HTMLElement>("[aria-label^='Remove output']")!.click())
    expect(draft.flow.outputs).toEqual([])
    await click("Flow")
    await click("Subflow")
    expect(draft.flow.outputs).toEqual([])

    await click("Add output")
    await click("Flow")
    unmount()
    await render(emptyFlow([], "subflow"))
    await click("Flow")
    await click("Subflow")
    expect(draft.flow.outputs).toEqual([])
  })

  it("shows which Kind is on", async () => {
    await render(emptyFlow([], "subflow"))
    expect(el("Subflow").className).toContain("border-node-subflow")
    expect(el("Flow").className).not.toContain("btn-primary")
    await click("Flow")
    expect(el("Flow").className).toContain("btn-primary")
    expect(el("Subflow").className).not.toContain("border-node-subflow")
  })

  it("gives a Subflow on workspace: inherit a shared workspace when it becomes a Flow", async () => {
    await render({ ...emptyFlow([], "subflow"), workspace: { type: "inherit" } })
    await click("Flow")
    expect(draft.flow.workspace).toEqual({ type: "shared" })
    const result = validateFlow(draft.flow)
    expect(result.ok ? [] : result.issues.filter(i => i.path.startsWith("workspace"))).toEqual([])
  })

  it("sums up the trigger's inputs, and selects the trigger", async () => {
    const flow = emptyFlow([], "subflow")
    flow.nodes = [{ ...flow.nodes[0]!, inputs: [{ key: "pr", type: "number", required: true }] } as Flow["nodes"][number]]
    await render(flow)
    const summary = host.querySelector<HTMLElement>("[data-inputs-summary]")!
    expect(summary.textContent).toContain("pr")
    expect(summary.textContent).toContain("number")
    await click("Edit inputs on the trigger")
    expect(onSelect).toHaveBeenCalledWith({ kind: "node", id: "inputs" })
  })

  it("adds, edits and removes an output", async () => {
    await render(emptyFlow([], "subflow"))
    await click("Add output")
    expect(draft.flow.outputs).toEqual([{ key: "output1", type: "string", value: "" }])
    await setValue("Output 1 key", "approved")
    await setValue("Output 1 type", "boolean")
    expect(draft.flow.outputs).toEqual([{ key: "approved", type: "boolean", value: "" }])
    expect(host.querySelector(`.cm-content[aria-label="Output 1 value"]`)).not.toBeNull()
    await click("Remove output 1")
    expect(draft.flow.outputs).toEqual([])
  })

  it("shows a validate error on the output it names", async () => {
    const flow = { ...emptyFlow([], "subflow"), outputs: [{ key: "a", type: "string" as const, value: "" }, { key: "b", type: "string" as const, value: "" }] }
    await render(flow, undefined, [{ path: "outputs.1.value", message: "outputs.1.value: reads nothing" }])
    expect(host.querySelector("[data-output-row='1'] [role=alert]")!.textContent).toBe("outputs.1.value: reads nothing")
    expect(host.querySelector("[data-output-row='0'] [role=alert]")).toBeNull()
  })
})

describe("a subflow Node's Inspector", () => {
  it("picks among Subflows, with id and version, then Flows without kind apart, and links to the Editor", async () => {
    await render(parent, { kind: "node", id: "review" })
    const picker = el<HTMLSelectElement>("Subflow")
    expect([...picker.options].map(o => o.textContent)).toEqual(["PR review · pr-review · v3", "Ticket · ticket"])
    expect(picker.querySelector("optgroup")!.label).toBe("Flows without kind: subflow")
    expect(picker.querySelector("optgroup")!.textContent).toBe("Ticket · ticket")
    expect(host.querySelector<HTMLAnchorElement>("a[data-open-subflow]")!.getAttribute("href")).toContain("pr-review")
  })

  it("takes the Subflows it is given, so a list read again after a save shows a new one, and never offers the open Flow", async () => {
    const fresh = { id: "lint", name: "Lint", ok: true, enabled: true, kind: "subflow", version: 1, inputs: [], outputs: [] } as FlowSummary
    const self = { ...fresh, id: "parent", name: "Parent" } as FlowSummary
    await render(parent, { kind: "node", id: "review" }, [], [...summaries, fresh, self])
    expect([...el<HTMLSelectElement>("Subflow").options].map(o => o.value)).toEqual(["pr-review", "lint", "ticket"])
  })

  it("asks for an inherited name such as toString, and gives no default hint a subflow Node wouldn't apply", async () => {
    const odd = [{ ...summaries[1]!, inputs: [{ key: "toString", type: "string", required: true, default: "x" }] } as FlowSummary]
    await render({ ...parent, nodes: [parent.nodes[0]!, { ...parent.nodes[1]!, input: {} }] } as Flow, { kind: "node", id: "review" }, [], odd)
    expect(host.querySelector("[data-missing]")!.textContent).toBe("PR review needs toString")
    const box = host.querySelector<HTMLElement>(`.cm-content[aria-label="Input toString"]`)!
    expect(EditorView.findFromDOM(box)!.state.doc.toString()).toBe("")
    expect(host.querySelector("[data-subflow-input='toString']")!.innerHTML).not.toContain("default: x")
  })

  it("has a row for each declared input, and says which required one is missing", async () => {
    await render(parent, { kind: "node", id: "review" })
    const rows = [...host.querySelectorAll<HTMLElement>("[data-subflow-input]")]
    expect(rows.map(r => r.dataset.subflowInput)).toEqual(["pr", "dryRun", "stale"])
    expect(rows[0]!.textContent).toContain("number")
    expect(rows[0]!.textContent).toContain("The PR's number")
    expect(rows[0]!.querySelector("[aria-label='required']")).not.toBeNull()
    expect(host.querySelector("[data-missing]")!.textContent).toBe("PR review needs pr")

    await click("Remove input stale")
    expect((draft.flow.nodes[1] as { input?: Record<string, string> }).input).toEqual({ dryRun: "true" })
  })

  it("shows validate's missing and undeclared inputs once, on their rows, and other input issues as they come", async () => {
    const issues = [
      { path: "nodes.review.input", message: "review: pr-review needs input pr" },
      { path: "nodes.review.input.stale", message: "review: pr-review doesn't declare input stale" },
      { path: "nodes.review.input.dryRun", message: "review: dryRun reads nodes.gone" },
    ]
    await render(parent, { kind: "node", id: "review" }, issues)
    expect(host.textContent).not.toContain("review: pr-review needs input pr")
    expect(host.textContent).not.toContain("doesn't declare input stale")
    expect(host.querySelector("[data-missing]")!.textContent).toBe("PR review needs pr")
    expect(host.textContent).toContain("not declared by PR review")
    expect(host.textContent).toContain("review: dryRun reads nodes.gone")
  })

  it("with each and no input, hands each item over and asks for no key", async () => {
    const each = { ...parent, nodes: [parent.nodes[0]!, { ...parent.nodes[1]!, each: "trigger.prs", input: undefined }] } as Flow
    await render(each, { kind: "node", id: "review" })
    expect(host.querySelector("[data-missing]")).toBeNull()
    expect(host.textContent).toContain("Each item is passed to PR review as its input")
  })

  it("with each, removing the last key keeps an empty input, and handing each item over is its own choice", async () => {
    const each = { ...parent, nodes: [parent.nodes[0]!, { ...parent.nodes[1]!, each: "trigger.prs", input: { stale: "x" } }] } as Flow
    await render(each, { kind: "node", id: "review" })
    await click("Remove input stale")
    expect((draft.flow.nodes[1] as { input?: unknown }).input).toEqual({})
    expect(host.textContent).not.toContain("Each item is passed to PR review as its input")

    await click("Pass each item as its input")
    expect((draft.flow.nodes[1] as { input?: unknown }).input).toBeUndefined()
    expect(host.textContent).toContain("Each item is passed to PR review as its input")
    expect(host.querySelector("[aria-label='Pass each item as its input']")).toBeNull()
  })

  it("without each, offers no choice to pass each item over", async () => {
    await render(parent, { kind: "node", id: "review" })
    expect(host.querySelector("[aria-label='Pass each item as its input']")).toBeNull()
  })

  it("still runs a Flow without kind: picks it, shows its trigger's inputs, and adds a key", async () => {
    const old = { ...parent, nodes: [parent.nodes[0]!, { ...parent.nodes[1]!, flow: "ticket", input: { key: "{{trigger.k}}" } }] } as Flow
    await render(old, { kind: "node", id: "review" })
    const picker = el<HTMLSelectElement>("Subflow")
    expect(picker.value).toBe("ticket")
    expect(picker.selectedOptions[0]!.disabled).toBe(false)
    expect(picker.textContent).not.toContain("not a Subflow")
    expect(host.querySelector("[data-subflow-input='key']")!.textContent).not.toContain("not declared")
    expect(host.querySelector("[data-plain-flow]")).not.toBeNull()

    await setValue("New input key", "extra")
    await click("Add input key")
    expect((draft.flow.nodes[1] as { input?: Record<string, string> }).input).toEqual({ key: "{{trigger.k}}", extra: "" })
  })

  it("for a Flow without kind and no input, says it gets this Run's trigger, and asks for no key", async () => {
    const old = { ...parent, nodes: [parent.nodes[0]!, { ...parent.nodes[1]!, flow: "ticket", input: undefined }] } as Flow
    await render(old, { kind: "node", id: "review" })
    expect(host.querySelector("[data-missing]")).toBeNull()
    expect(host.textContent).toContain("Ticket gets this Run's trigger data as its input")
    expect(host.textContent).not.toContain("Each item is passed")
  })

  it("lists what it returns, with the path a parent reads", async () => {
    await render(parent, { kind: "node", id: "review" })
    const returns = host.querySelector<HTMLElement>("[data-returns]")!
    expect(returns.textContent).toContain("approved")
    expect(returns.textContent).toContain("boolean")
    expect(returns.textContent).toContain("nodes.review.output.approved")
    expect(returns.querySelector("[data-each]")).toBeNull()
  })

  it("with each, gives the path into each child's entry", async () => {
    const each = { ...parent, nodes: [parent.nodes[0]!, { ...parent.nodes[1]!, each: "trigger.prs" }] } as Flow
    await render(each, { kind: "node", id: "review" })
    const returns = host.querySelector<HTMLElement>("[data-returns]")!
    expect(returns.textContent).toContain("nodes.review.output[i].output.approved")
    expect(returns.querySelector("[data-each]")!.textContent).toContain("Runs once per item")
  })

  it("with each and toleratedFailures, gives the path through items", async () => {
    const each = { ...parent, nodes: [parent.nodes[0]!, { ...parent.nodes[1]!, each: "trigger.prs", toleratedFailures: 1 }] } as Flow
    await render(each, { kind: "node", id: "review" })
    const returns = host.querySelector<HTMLElement>("[data-returns]")!
    expect(returns.textContent).toContain("nodes.review.output.items[i].output.approved")
    expect(returns.querySelector("[data-each]")!.textContent).toContain("failed")
  })
})
