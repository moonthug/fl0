// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import { diffText } from "@fl0/graph"
import { TextDiff } from "./TextDiff.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let unmount = () => {}
afterEach(() => unmount())

function mount(el: React.ReactElement) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(el))
  unmount = () => { act(() => root.unmount()); host.remove() }
}

const hunks = diffText("Review the fix.\nCheck the tests.\nApprove it.", "Review the fix.\nCheck every test.\nApprove it.")
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })) })

describe("TextDiff", () => {
  it("shows a prompt's removed and added lines, numbered, with the changed words marked", () => {
    mount(<TextDiff hunks={hunks} />)
    const del = host.querySelector('[data-op="del"]')!
    const add = host.querySelector('[data-op="add"]')!

    expect(del.textContent).toContain("Check the tests.")
    expect(add.textContent).toContain("Check every test.")
    expect(del.className).toContain("bg-error/10")
    expect(add.className).toContain("bg-success/10")
    expect([...add.querySelectorAll("mark")].map(m => m.textContent)).toEqual(["every test."])
    expect([...add.querySelectorAll("[data-line]")].map(n => n.textContent)).toEqual(["", "2"])
  })

  it("lays the two sides next to each other when split", () => {
    mount(<TextDiff hunks={hunks} />)
    click(host.querySelector('button[aria-label="Split"]')!)
    const row = host.querySelector('[data-op="del"]')!.closest("tr")!

    expect(row.querySelector('[data-op="add"]')?.textContent).toContain("Check every test.")
  })
})
