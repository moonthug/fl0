// @vitest-environment happy-dom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { FlowSummary } from "../lib/api.ts"
import { FlowSelect } from "./FlowSelect.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const flow = (id: string, name: string, more: Partial<FlowSummary> = {}): FlowSummary => ({ id, name, ok: true, enabled: true, kind: "flow", version: 3, ...more })
const FLOWS = [flow("ticket", "Ticket to PR"), flow("review", "Review the PR", { kind: "subflow", version: 12 }), flow("merge", "Merge PRs"), flow("broken", "broken", { ok: false, version: undefined })]

describe("FlowSelect", () => {
  let host: HTMLElement
  let root: Root
  const onChange = vi.fn()

  const render = (value?: string, flows = FLOWS) => act(() => root.render(<FlowSelect flows={flows} value={value} unsaved="New Flow" onChange={onChange} />))
  const control = () => host.querySelector<HTMLButtonElement>("[role=combobox]")!
  const open = () => act(() => control().click())
  const press = (key: string) => act(() => { control().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })) })
  // The list from the top: each heading by its icon and text, each Flow by its id.
  const listed = () => [...host.querySelectorAll<HTMLElement>("[role=listbox] > li")].map(li => (
    li.hasAttribute("data-heading") ? `${li.querySelector<HTMLElement>("[data-kind]")!.dataset.kind}: ${li.textContent}` : li.dataset.value
  ))

  beforeEach(() => {
    host = document.body.appendChild(document.createElement("div"))
    root = createRoot(host)
    onChange.mockClear()
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("lists Flows, then Subflows, each under a heading with its icon and count", () => {
    render("ticket")
    open()

    expect(listed()).toEqual(["flow: Flows3", "ticket", "merge", "broken", "subflow: Subflows1", "review"])
  })

  it("has no Subflows heading when there are none", () => {
    render("ticket", FLOWS.slice(0, 1))
    open()

    expect(listed()).toEqual(["flow: Flows1", "ticket"])
  })

  it("shows each Flow's version, and none for one that doesn't validate", () => {
    render("ticket")
    open()
    const chip = (id: string) => host.querySelector(`[data-value="${id}"][role=option] [data-version]`)?.textContent

    expect([chip("ticket"), chip("review"), chip("broken")]).toEqual(["v3", "v12", undefined])
  })

  it("shows what is open by its icon and name, and a Flow not saved yet by its name", () => {
    render("review")
    expect(control().querySelector<HTMLElement>("[data-kind]")!.dataset.kind).toBe("subflow")
    expect(control().textContent).toBe("Review the PR")

    render(undefined)
    expect(control().textContent).toBe("New Flow")
  })

  it("moves past the headings by arrow and by first letter, without the page seeing the letter", () => {
    const onPage = vi.fn()
    window.addEventListener("keydown", onPage)
    render("ticket")
    open()
    press("r")
    press("Enter")
    window.removeEventListener("keydown", onPage)

    expect(onChange).toHaveBeenLastCalledWith("review")
    expect(onPage.mock.calls.map(([e]) => (e as KeyboardEvent).key)).toEqual(["Enter"])

    open()
    press("ArrowUp")
    press("Enter")
    expect(onChange).toHaveBeenLastCalledWith("review")
  })
})
