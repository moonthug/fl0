// @vitest-environment happy-dom
import { NODE_TYPES } from "@fl0/graph"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { NODE_DRAG_TYPE, Palette } from "./Palette.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../lib/catalog.ts", () => ({ useCatalog: () => undefined }))

let host: HTMLElement
let root: Root
const onAdd = vi.fn()

function mount() {
  host = document.createElement("div")
  root = createRoot(host)
  act(() => root.render(<Palette onAdd={onAdd} onAddNote={() => {}} />))
}

beforeEach(() => {
  localStorage.clear()
  mount()
})
afterEach(() => act(() => root.unmount()))

const toggle = () => act(() => host.querySelector<HTMLElement>("button[aria-expanded]")!.click())
const nodes = () => [...host.querySelectorAll<HTMLElement>("button[draggable=true][aria-label$=' node']")]

it("shrinks to icons that still drag and add, and stays shrunk on the next visit", () => {
  expect(host.textContent).toContain("Claude works a prompt")

  toggle()
  expect(host.textContent).toBe("")
  expect(nodes()).toHaveLength(NODE_TYPES.length)

  const setData = vi.fn()
  const drag = Object.assign(new Event("dragstart", { bubbles: true }), { dataTransfer: { setData } })
  act(() => { nodes()[1]!.dispatchEvent(drag) })
  expect(setData).toHaveBeenCalledWith(NODE_DRAG_TYPE, NODE_TYPES[1])

  act(() => nodes()[1]!.click())
  expect(onAdd).toHaveBeenCalledWith(NODE_TYPES[1])

  act(() => root.unmount())
  mount()
  expect(host.textContent).toBe("")

  toggle()
  expect(host.textContent).toContain("Claude works a prompt")
})
