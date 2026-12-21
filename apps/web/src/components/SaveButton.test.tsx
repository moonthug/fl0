// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { SaveResult } from "../lib/api.ts"
import { SaveButton } from "./SaveButton.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Restored = { version: number; hash: string | null }
const save = vi.fn<(flow: Flow, note?: string, restoredFrom?: Restored) => Promise<SaveResult>>()
vi.mock("../lib/api.ts", () => ({ api: { save: (...args: [Flow, string?, Restored?]) => save(...args) } }))

const flow = Flow.parse({ id: "bug-fix", name: "Bug fix", version: 1, policy: { budgetUsd: 1 }, nodes: [{ id: "start", type: "trigger", label: "Go", source: "manual", x: 0, y: 0 }], edges: [] })

let host: HTMLDivElement
let unmount = () => {}
const onSaved = vi.fn()

beforeEach(() => {
  save.mockReset().mockResolvedValue({ ok: true, flow: { ...flow, version: 2 } })
  onSaved.mockReset()
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove() }
  act(() => root.render(<SaveButton flow={flow} dirty issues={0} onSaved={onSaved} />))
})
afterEach(() => unmount())

const note = () => host.querySelector<HTMLInputElement>('input[aria-label="What changed?"]')!
const saveButton = () => [...host.querySelectorAll("button")].find(b => b.textContent?.startsWith("Save"))!
function type(text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(note(), text)
  act(() => { note().dispatchEvent(new Event("input", { bubbles: true })) })
}
const click = () => act(async () => { saveButton().dispatchEvent(new MouseEvent("click", { bubbles: true })) })

describe("SaveButton", () => {
  it("has an empty note by default and saves without one", async () => {
    expect(note().value).toBe("")
    await click()

    expect(save).toHaveBeenCalledWith(flow, undefined)
  })

  it("sends the note with the save and clears it once saved", async () => {
    type("Review loop gives up after 3 rounds")
    await click()

    expect(save).toHaveBeenCalledWith(flow, "Review loop gives up after 3 rounds")
    expect(onSaved).toHaveBeenCalled()
    expect(note().value).toBe("")
  })

  it("keeps the note when the save is refused", async () => {
    save.mockResolvedValue({ ok: false, status: 409, error: "stale", issues: [] })
    type("Retry twice")
    await click()

    expect(note().value).toBe("Retry twice")
  })
})

describe("SaveButton on a restored draft", () => {
  it("sends the version the draft was restored from", async () => {
    unmount()
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    unmount = () => { act(() => root.unmount()); host.remove() }
    act(() => root.render(<SaveButton flow={flow} dirty issues={0} onSaved={onSaved} restoredFrom={{ version: 1, hash: "aaaaaaaaaaaa" }} />))
    await click()

    expect(save).toHaveBeenCalledWith(flow, undefined, { version: 1, hash: "aaaaaaaaaaaa" })
  })
})
