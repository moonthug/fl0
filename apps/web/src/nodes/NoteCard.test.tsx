// @vitest-environment happy-dom
import { ReactFlowProvider, type NodeProps } from "@xyflow/react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { FlowNote } from "@fl0/graph"
import type { NoteNode } from "../lib/toFlow.ts"
import { NOTE_FOLD, NoteCard, NoteEditingContext, type NoteEditing } from "./NoteCard.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const note: FlowNote = { id: "why", x: 0, y: 0, width: 320, height: 200, text: "## Reviews\n\n- one\n- **two**\n\n[doc](https://x.dev)", color: "blue" }

describe("NoteCard", () => {
  let host: HTMLElement
  let root: Root
  const editing: NoteEditing = { setText: vi.fn(), endEdit: vi.fn() }

  async function show(props: { readOnly?: boolean; zoom?: number; selected?: boolean; edit?: NoteEditing } = {}) {
    const node = { id: "note:why", data: { note, readOnly: props.readOnly }, selected: props.selected ?? false } as unknown as NodeProps<NoteNode>
    const card = <ReactFlowProvider><NoteCard {...node} zoom={props.zoom} /></ReactFlowProvider>
    await act(async () => root.render(props.edit ? <NoteEditingContext.Provider value={props.edit}>{card}</NoteEditingContext.Provider> : card))
  }

  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("renders its markdown as a heading, a list and a safe link, with no handles", async () => {
    await show()
    expect(host.querySelector("h3")!.textContent).toBe("Reviews")
    expect([...host.querySelectorAll("li")].map(l => l.textContent)).toEqual(["one", "two"])
    expect(host.querySelector("li strong")!.textContent).toBe("two")
    const link = host.querySelector("a")!
    expect(link.getAttribute("href")).toBe("https://x.dev")
    expect(link.getAttribute("rel")).toBe("noopener noreferrer")
    expect(host.querySelector(".react-flow__handle")).toBeNull()
  })

  it("shows its colour only in the folded corner, yellow when unset", async () => {
    await show()
    expect(host.querySelector("[data-fold]")!.className).toContain(NOTE_FOLD.blue)
    expect(NOTE_FOLD.yellow).toMatch(/^[\w-[\]#]+/)
    expect(host.querySelector("[data-note]")!.className).not.toContain(NOTE_FOLD.blue)
  })

  it("opens a textarea on double-click in the Editor, types through the draft, and Escape closes it", async () => {
    await show({ edit: editing })
    await act(async () => host.querySelector("[data-note]")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
    const area = host.querySelector("textarea")!
    expect(area.value).toBe(note.text)
    expect(area.className).toContain("nodrag")
    expect([...host.querySelectorAll("[role=tab]")].map(t => t.textContent)).toEqual(["Write", "Preview"])
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "# New")
      area.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(editing.setText).toHaveBeenCalledWith("why", "# New")
    await act(async () => area.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    expect(host.querySelector("textarea")).toBeNull()
    expect(editing.endEdit).toHaveBeenCalled()
  })

  it("doesn't edit on a read-only canvas", async () => {
    await show({ readOnly: true, edit: editing })
    await act(async () => host.querySelector("[data-note]")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
    expect(host.querySelector("textarea")).toBeNull()
  })

  it("becomes a silhouette with a chip below 45% zoom, its text hidden", async () => {
    await show({ zoom: 0.3 })
    expect(host.querySelector("[data-note-chip]")).not.toBeNull()
    expect(host.querySelector("li")).toBeNull()
  })

  it("offers eight square resize handles when selected in the Editor, and none read-only", async () => {
    await show({ selected: true, edit: editing })
    const handles = [...host.querySelectorAll(".react-flow__resize-control.handle")]
    expect(handles).toHaveLength(8)
    const sides = (h: Element) => ["top", "right", "bottom", "left"].filter(side => h.classList.contains(side))
    expect(handles.filter(h => sides(h).length === 1).flatMap(sides).sort()).toEqual(["bottom", "left", "right", "top"])
    await show({ selected: true, readOnly: true, edit: editing })
    expect(host.querySelector(".react-flow__resize-control")).toBeNull()
  })

  it("colours the markdown marks in Write in the syntax colour (primary), behind the textarea", async () => {
    await show({ edit: editing })
    await act(async () => host.querySelector("[data-note]")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
    const spans = [...host.querySelectorAll("[data-marks] span")]
    for (const span of spans) expect(span.className).toBe("text-[color:var(--color-syntax-keyword)]")
    const marks = spans.map(m => m.textContent)
    expect(marks).toContain("##")
    expect(marks).toContain("-")
    expect(marks).toContain("**")
    expect(host.querySelector("[data-marks]")!.textContent).toBe(`${note.text}\n`)
  })

  const openPreview = async () => {
    await act(async () => host.querySelector("[data-note]")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
    const preview = [...host.querySelectorAll<HTMLButtonElement>("[role=tab]")].find(t => t.textContent === "Preview")!
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true })
    preview.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    await act(async () => preview.click())
    await act(async () => new Promise(r => setTimeout(r, 0)))
  }

  it("moves focus into Preview when it opens, so Escape from there ends the edit", async () => {
    await show({ edit: editing })
    await openPreview()
    expect(host.querySelector("textarea")).toBeNull()
    expect(host.querySelector("[role=tab][aria-selected=true]")!.textContent).toBe("Preview")
    expect(host.querySelector("[data-note]")!.contains(document.activeElement)).toBe(true)
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    expect(host.querySelector("[role=tab]")).toBeNull()
  })

  it("ends the edit in Preview when focus goes outside the card", async () => {
    const outside = document.createElement("button")
    document.body.append(outside)
    await show({ edit: editing })
    await openPreview()
    expect(host.querySelector("[role=tab]")).not.toBeNull()
    await act(async () => outside.focus())
    await act(async () => new Promise(r => setTimeout(r, 0)))
    expect(host.querySelector("[role=tab]")).toBeNull()
    outside.remove()
  })

  it("lets the toolbar wrap, so every mark button stays reachable on a narrow note", async () => {
    await show({ edit: editing })
    await act(async () => host.querySelector("[data-note]")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
    expect(host.querySelector("[role=tablist]")!.parentElement!.className).toContain("flex-wrap")
  })
})
