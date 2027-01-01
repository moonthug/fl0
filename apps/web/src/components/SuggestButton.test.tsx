// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { api, type SuggestResult } from "../lib/api.ts"
import { SuggestButton, modelLabel, savedModel } from "./SuggestButton.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const at = { x: 0, y: 0 }
const flow = Flow.parse({
  id: "demo",
  name: "Demo",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
    { id: "build", type: "agent", label: "Build", prompt: "", output: {}, ...at },
    { id: "test", type: "script", label: "Test", cmd: ["make"], ...at },
  ],
  edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "b", from: { node: "build", port: "out" }, to: { node: "test", port: "in" } }],
})

let unmount = () => {}
beforeEach(() => localStorage.clear())
afterEach(() => {
  unmount()
  vi.restoreAllMocks()
})

function render(props: { type?: "agent" | "script"; field?: string; value?: string | string[] } = {}) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const onAccept = vi.fn()
  const { type = "agent", field = "prompt", value = "" } = props
  act(() => root.render(<SuggestButton type={type} field={field} value={value} context={{ flow, nodeId: type === "agent" ? "build" : "test" }} onAccept={onAccept} />))
  unmount = () => { act(() => root.unmount()); host.remove() }

  return { host, onAccept }
}

const byLabel = <T extends Element>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)
const buttonNamed = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find(b => b.textContent?.includes(text))!

function type(box: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text)
  act(() => { box.dispatchEvent(new Event("input", { bubbles: true })) })
}

function choose(select: HTMLSelectElement, value: string) {
  select.value = value
  act(() => { select.dispatchEvent(new Event("change", { bubbles: true })) })
}

async function suggestWith(result: SuggestResult, instruction = "check the build") {
  const spy = vi.spyOn(api, "suggest").mockResolvedValue(result)
  act(() => byLabel<HTMLButtonElement>("Suggest a prompt")!.click())
  type(byLabel<HTMLTextAreaElement>("What you want")!, instruction)
  choose(byLabel<HTMLSelectElement>("Model")!, "claude-haiku-5-5")
  await act(async () => buttonNamed("Suggest").click())

  return spy
}

describe("SuggestButton", () => {
  it("is an icon button named for what it suggests, and shows nothing for a field without suggestions", () => {
    const { host } = render()
    expect(host.querySelector("button")!.getAttribute("aria-label")).toBe("Suggest a prompt")
    unmount()

    expect(render({ field: "model" }).host.querySelector("button")).toBeNull()
  })

  it("opens a box for what's wanted and a model select, with the default model", () => {
    render()
    act(() => byLabel<HTMLButtonElement>("Suggest a prompt")!.click())

    expect(document.querySelector("[role=dialog]")).not.toBeNull()
    expect(byLabel<HTMLSelectElement>("Model")!.value).toBe("claude-sonnet-5-5")
    expect(buttonNamed("Suggest").disabled).toBe(true)
  })

  it("sends the instruction, the model and the Flow around the node, and remembers the model", async () => {
    render()
    const spy = await suggestWith({ ok: true, suggestion: "Build it" })

    expect(spy).toHaveBeenCalledWith(expect.objectContaining({
      field: { type: "agent", key: "prompt" },
      instruction: "check the build",
      model: "claude-haiku-5-5",
      context: expect.objectContaining({ upstream: [expect.objectContaining({ id: "start" })] }),
    }), expect.any(AbortSignal))
    expect(savedModel()).toBe("claude-haiku-5-5")
    expect(byLabel("Suggestion")!.textContent).toBe("Build it")
  })

  it("writes the value only on Accept", async () => {
    const { onAccept } = render()
    await suggestWith({ ok: true, suggestion: "Build it" })
    expect(onAccept).not.toHaveBeenCalled()

    act(() => buttonNamed("Accept").click())
    expect(onAccept).toHaveBeenCalledWith("Build it")
    expect(document.querySelector("[role=dialog]")).toBeNull()
  })

  it("leaves the field alone on Discard", async () => {
    const { onAccept } = render()
    await suggestWith({ ok: true, suggestion: "Build it" })

    act(() => buttonNamed("Discard").click())
    expect(onAccept).not.toHaveBeenCalled()
    expect(byLabel("Suggestion")).toBeNull()
  })

  it("accepts a command as its arguments", async () => {
    const { onAccept } = render({ type: "script", field: "cmd", value: ["make"] })
    vi.spyOn(api, "suggest").mockResolvedValue({ ok: true, suggestion: ["make", "test"] })
    act(() => byLabel<HTMLButtonElement>("Suggest a command")!.click())
    // A filled-in field can be improved without saying how.
    await act(async () => buttonNamed("Suggest").click())
    act(() => buttonNamed("Accept").click())

    expect(onAccept).toHaveBeenCalledWith(["make", "test"])
  })

  it("shows an error in the popover", async () => {
    render()
    await suggestWith({ ok: false, error: "Claude couldn't be reached" })

    expect(document.querySelector("[role=alert]")!.textContent).toBe("Claude couldn't be reached")
  })

  it("closes on Escape", () => {
    render()
    act(() => byLabel<HTMLButtonElement>("Suggest a prompt")!.click())
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })) })

    expect(document.querySelector("[role=dialog]")).toBeNull()
  })

  it("names models briefly", () => {
    expect(modelLabel("claude-sonnet-5-5")).toBe("Sonnet 5.5")
    expect(modelLabel("claude-fable-5-2")).toBe("Fable 5.2")
  })
})
