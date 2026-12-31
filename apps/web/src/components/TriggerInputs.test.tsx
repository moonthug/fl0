// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Flow, type TriggerInput } from "@fl0/graph"
import { useFlowDraft, type FlowDraft } from "../lib/draft.ts"
import { Inspector } from "./Inspector.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const child = Flow.parse({
  id: "child", name: "Child", version: 1, policy: { budgetUsd: 1 },
  nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0, inputs: [{ key: "number", type: "number", required: true }, { key: "dryRun", type: "boolean" }] }],
  edges: [],
})

vi.mock("../lib/api.ts", () => ({
  api: { catalog: async () => ({}), skills: async () => [], runs: async () => [], flows: async () => [], channels: async () => ({ ui: {} }), flow: async () => ({ id: "child", ok: true, flow: child }), flowQueue: async () => ({ queue: null }) },
}))

const at = { label: "N", x: 0, y: 0 }
const flowWith = (trigger: Record<string, unknown>) => Flow.parse({
  id: "f", name: "F", version: 1, policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", ...at, ...trigger },
    { id: "build", type: "agent", prompt: "Build {{trigger.issue.key}} at {{ trigger.sha }}", output: {}, ...at },
    { id: "sub", type: "subflow", flow: "child", input: { number: "1" }, ...at },
  ],
  edges: [{ id: "a", from: "start", to: "build" }],
})

let draft: FlowDraft
let host: HTMLElement
let unmount = () => {}
afterEach(() => unmount())

function Harness({ flow, id }: { flow: Flow; id: string }) {
  draft = useFlowDraft(flow)
  const noop = () => {}
  return <Inspector flow={draft.flow} issues={[]} selection={{ kind: "node", id }} flowIds={["child"]} updateFlow={draft.updateFlow} updateNode={draft.updateNode} updateEdge={draft.updateEdge} onSelect={noop} onClose={noop} />
}

async function render(flow: Flow, id = "start") {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<Harness flow={flow} id={id} />))
  unmount = () => {
    act(() => root.unmount())
    host.remove()
  }
}

const inputs = () => (draft.flow.nodes.find(n => n.id === "start") as { inputs?: TriggerInput[] }).inputs
const el = <T extends HTMLElement>(label: string) => host.querySelector<T>(`[aria-label="${label}"]`)!
const button = (label: string) => act(async () => el<HTMLButtonElement>(label).click())
// Each change ends its undo step, as leaving the field does on the canvas.
const step = async (change: () => Promise<void> | void) => {
  await change()
  await act(async () => draft.endGroup())
}
const setValue = (label: string, value: string) => act(async () => {
  const target = el<HTMLInputElement | HTMLSelectElement>(label)
  const proto = target instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(target, value)
  target.dispatchEvent(new Event(target instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }))
})

describe("a manual trigger's Inputs section", () => {
  it("adds and edits an input, each change undoable", async () => {
    await render(flowWith({ source: "manual" }))
    await step(() => button("Add input"))
    expect(inputs()).toEqual([{ key: "input1", type: "string", required: false }])

    await step(() => setValue("Input 1 key", "number"))
    await step(() => setValue("Input 1 type", "number"))
    await step(() => button("Input 1 required"))
    await step(() => setValue("Input 1 default", "3"))
    await step(() => setValue("Input 1 description", "How many"))
    expect(inputs()).toEqual([{ key: "number", type: "number", required: true, default: "3", description: "How many" }])

    await act(async () => draft.undo())
    expect(inputs()![0]).not.toHaveProperty("description")
    await act(async () => draft.undo())
    expect(inputs()![0]).not.toHaveProperty("default")
    await act(async () => draft.undo())
    expect(inputs()![0]!.required).toBe(false)
    await act(async () => draft.undo())
    expect(inputs()![0]!.type).toBe("string")
    await act(async () => draft.undo())
    expect(inputs()![0]!.key).toBe("input1")
    await act(async () => draft.undo())
    expect(inputs()).toBeUndefined()
  })

  it("reorders and removes inputs, each undoable", async () => {
    await render(flowWith({ source: "manual", inputs: [{ key: "a" }, { key: "b" }] }))
    await step(() => button("Move input 2 up"))
    expect(inputs()!.map(i => i.key)).toEqual(["b", "a"])
    await step(() => button("Remove input 1"))
    expect(inputs()!.map(i => i.key)).toEqual(["a"])

    await act(async () => draft.undo())
    expect(inputs()!.map(i => i.key)).toEqual(["b", "a"])
    await act(async () => draft.undo())
    expect(inputs()!.map(i => i.key)).toEqual(["a", "b"])
  })

  it("hints at keys the Flow reads but doesn't declare, and Adds one in a click", async () => {
    await render(flowWith({ source: "manual", inputs: [{ key: "issue", type: "object" }] }))
    expect(host.textContent).toContain("trigger.sha")
    expect(el("Add trigger.issue")).toBeNull()

    await step(() => button("Add trigger.sha"))
    expect(inputs()!.map(i => [i.key, i.type])).toEqual([["issue", "object"], ["sha", "string"]])
    expect(el("Add trigger.sha")).toBeNull()
  })

  it("Adds a key the Flow reads inside, such as trigger.issue.key, as an object", async () => {
    await render(flowWith({ source: "manual" }))
    await step(() => button("Add trigger.issue"))
    expect(inputs()).toEqual([{ key: "issue", type: "object", required: false }])
  })

  it("doesn't show on a cron or adapter trigger", async () => {
    await render(flowWith({ source: "cron", cron: "0 12 * * *" }))
    expect(el("Add input")).toBeNull()
    unmount()
    await render(flowWith({ source: "adapter", adapter: "github", event: "pr.comment" }))
    expect(el("Add input")).toBeNull()
  })
})

describe("a subflow Node's input", () => {
  it("suggests the child's declared input keys, and adds one in a click", async () => {
    await render(flowWith({ source: "manual" }), "sub")
    await act(async () => new Promise(r => setTimeout(r, 0)))
    expect(el("Add input number")).toBeNull()

    await step(() => button("Add input dryRun"))
    expect((draft.flow.nodes.find(n => n.id === "sub") as { input?: Record<string, string> }).input).toEqual({ number: "1", dryRun: "" })
  })
})
