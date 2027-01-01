// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CopyResult } from "../lib/api.ts"
import { SaveAsNewFlowDialog } from "./SaveAsNewFlowDialog.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const copyVersion = vi.fn<(id: string, version: number, newId: string, opts: { hash?: string | null; name?: string }) => Promise<CopyResult>>()
vi.mock("../lib/api.ts", () => ({ api: { copyVersion: (...args: Parameters<typeof copyVersion>) => copyVersion(...args) } }))

const v12 = Flow.parse({
  id: "bug-fix", name: "Bug fix", version: 12, policy: { budgetUsd: 1 },
  nodes: [
    { id: "ticket", type: "trigger", label: "Bug filed", source: "adapter", adapter: "itsaplan", event: "issue.queue", x: 0, y: 0 },
    { id: "done", type: "end", label: "Done", x: 200, y: 0 },
  ],
  edges: [{ id: "t-d", from: { node: "ticket", port: "out" }, to: { node: "done", port: "in" } }],
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const onSaved = vi.fn()

beforeEach(() => {
  copyVersion.mockReset()
  onSaved.mockReset()
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(<SaveAsNewFlowDialog fromId="bug-fix" version={{ version: 12, hash: "aaaaaaaaaaaa" }} flow={v12} taken={["bug-fix", "bug-fix-strict"]} onClose={() => {}} onSaved={onSaved} />))
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const idInput = () => host.querySelector<HTMLInputElement>('input[aria-label="New id"]')!
function typeId(text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(idInput(), text)
  act(() => { idInput().dispatchEvent(new Event("input", { bubbles: true })) })
}
const submit = () => act(async () => { [...host.querySelectorAll("button")].find(b => b.textContent?.includes("Save as new Flow"))!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })

describe("SaveAsNewFlowDialog", () => {
  it("lists the triggers the copy makes manual, and the history row it writes", () => {
    expect(host.textContent).toContain("Triggers made manual1")
    expect(host.textContent).toContain("Bug filed")
    expect(host.textContent).toContain("parent bug-fix v12")
  })

  it("says an id is taken before sending, and shows the server's refusal", async () => {
    typeId("bug-fix-strict")
    expect(host.textContent).toContain("taken")

    typeId("bug-fix-new")
    copyVersion.mockResolvedValue({ ok: false, status: 409, error: 'a Flow "bug-fix-new" already exists' })
    await submit()

    expect(copyVersion).toHaveBeenCalledWith("bug-fix", 12, "bug-fix-new", { hash: "aaaaaaaaaaaa", name: "Bug fix (copy)" })
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('a Flow "bug-fix-new" already exists')
    expect(onSaved).not.toHaveBeenCalled()
  })

  it("refuses an id that isn't one", () => {
    typeId("Bug Fix")

    expect(host.textContent).toContain("lowercase letters, digits and dashes")
  })

  it("opens the new Flow once saved", async () => {
    typeId("bug-fix-new")
    copyVersion.mockResolvedValue({ ok: true, flow: { ...v12, id: "bug-fix-new", version: 1 }, changedTriggers: [{ nodeId: "ticket", label: "Bug filed", from: "adapter" }] })
    await submit()

    expect(onSaved).toHaveBeenCalledWith("bug-fix-new")
  })
})
