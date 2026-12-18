// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { EditorView } from "@codemirror/view"
import { emptyFlow } from "../lib/draft.ts"
import { afterEach, describe, expect, it, vi } from "vitest"
import { CommandEditor } from "./CommandEditor.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const script = ["sh", "-c", "printf '%s\\n' \"$1\"", "name", "{{run.id}}"]

let unmount = () => {}
afterEach(() => unmount())

function render(items: string[], withContext = false) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const change = vi.fn<(next: string[]) => void>()
  const context = withContext ? { flow: emptyFlow(), nodeId: "s" } : undefined
  act(() => root.render(<CommandEditor id="field-cmd" items={items} context={context} change={change} />))
  unmount = () => { act(() => root.unmount()); host.remove() }

  return { host, change }
}

const button = (host: HTMLElement, name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!

// React listens for input events and reads the value through the prototype's setter.
function type(box: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text)
  act(() => { box.dispatchEvent(new Event("input", { bubbles: true })) })
}

describe("CommandEditor without a node", () => {
  it("names the program, the script and each $n, and keeps the field's id on the first box", () => {
    const { host } = render(script)
    const boxes = [...host.querySelectorAll("textarea")]

    expect(boxes.map(b => b.getAttribute("aria-label"))).toEqual(["Program", "Argument 1", "Script", "Argument 3 ($0)", "Argument 4 ($1)"])
    expect(boxes[0]!.id).toBe("field-cmd")
    expect(host.textContent).toContain("$1")
  })

  it("sends an edit with its newline as one argument", () => {
    const { host, change } = render(script)
    type(host.querySelectorAll("textarea")[2]!, "set -e\nprintf %s \"$1\"")

    expect(change).toHaveBeenLastCalledWith(["sh", "-c", "set -e\nprintf %s \"$1\"", "name", "{{run.id}}"])
  })

  it("adds an empty argument and removes one", () => {
    const { host, change } = render(["pnpm", "test"])
    act(() => button(host, "Remove Argument 1").click())
    expect(change).toHaveBeenLastCalledWith(["pnpm"])

    act(() => host.querySelector<HTMLButtonElement>("button:not([aria-label])")!.click())
    expect(change).toHaveBeenLastCalledWith(["pnpm", "test", ""])
  })

  it("moves an argument up and down, and can't move past the ends", () => {
    const { host, change } = render(["git", "a", "b"])
    act(() => button(host, "Move Argument 2 up").click())
    expect(change).toHaveBeenLastCalledWith(["git", "b", "a"])
    act(() => button(host, "Move Argument 1 down").click())
    expect(change).toHaveBeenLastCalledWith(["git", "b", "a"])

    expect(button(host, "Move Program up").disabled).toBe(true)
    expect(button(host, "Move Argument 2 down").disabled).toBe(true)
  })

  it("keeps an empty argument", () => {
    const { host, change } = render(["sh", "-c", "", ""])
    type(host.querySelectorAll("textarea")[1]!, "-ec")

    expect(change).toHaveBeenLastCalledWith(["sh", "-ec", "", ""])
  })
})

describe("CommandEditor on a node", () => {
  it("edits each argument in a template box, a newline and all", () => {
    const { host, change } = render(script, true)
    const contents = [...host.querySelectorAll(".cm-content")]
    expect(contents.map(c => c.getAttribute("aria-label"))).toEqual(["Program", "Argument 1", "Script", "Argument 3 ($0)", "Argument 4 ($1)"])
    expect(contents[0]!.id).toBe("field-cmd")

    const view = EditorView.findFromDOM(contents[2] as HTMLElement)!
    act(() => view.dispatch({ changes: { from: 0, insert: "set -e\n" } }))

    expect(change).toHaveBeenLastCalledWith(["sh", "-c", "set -e\nprintf '%s\\n' \"$1\"", "name", "{{run.id}}"])
  })
})
