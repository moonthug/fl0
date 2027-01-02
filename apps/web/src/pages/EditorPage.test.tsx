// @vitest-environment happy-dom
import { ReactFlowProvider } from "@xyflow/react"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Flow } from "@fl0/graph"
import { emptyFlow } from "../lib/draft.ts"
import { EditorPage } from "./EditorPage.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const flowNamed = (id: string): Flow => ({ ...emptyFlow(), id, name: id.toUpperCase() })
const list = [{ id: "a", name: "A" }, { id: "b", name: "B" }]

const flows = vi.fn(async () => list)
const flow = vi.fn(async (id: string) => ({ ok: true, flow: flowNamed(id) }))
// The adapters' output schemas, which the editor checks a Flow's references against.
const catalog = async () => ({ git: { ops: { pr: { type: "object", properties: { headSha: { type: "string" } } } }, triggers: {} } })
vi.mock("../lib/api.ts", () => ({ api: { flows: () => flows(), flow: (id: string) => flow(id), catalog: () => catalog() } }))

let saved: (flow: Flow) => void = () => {}
vi.mock("../components/SaveButton.tsx", () => ({
  SaveButton: (props: { onSaved(flow: Flow): void }) => {
    saved = props.onSaved
    return null
  },
}))
vi.mock("../components/VersionsView.tsx", () => ({ VersionsView: () => <div data-versions /> }))
vi.mock("../components/Inspector.tsx", () => ({
  // A click stands for its close button; the chip stands for a note's red colour chip.
  Inspector: (props: { selection?: { kind: string; id: string }; onClose(): void; updateNote?(id: string, patch: object): void }) => (
    <div data-inspector={props.selection?.id ?? "flow"} data-kind={props.selection?.kind} onClick={props.onClose}>
      {props.selection?.kind === "note" && <button type="button" data-red onClick={e => { e.stopPropagation(); props.updateNote?.(props.selection!.id, { color: "red" }) }} />}
    </div>
  ),
}))
vi.mock("../components/Palette.tsx", () => ({ Palette: (props: { onAddNote(): void }) => <button type="button" data-add-note onClick={props.onAddNote} />, NODE_DRAG_TYPE: "x", NOTE_DRAG_TYPE: "y" }))
type CanvasProps = {
  nodes?: { id: string; type?: string; measured?: unknown; data?: unknown; selected?: boolean }[]
  nodeTypes?: Record<string, (props: object) => ReactNode>
  onNodesChange?(changes: { toArray(): unknown[] }): void
  onDelete?(deleted: { nodes: { id: string }[]; edges: { id: string }[] }): void
  onNodeDragStop?(): void
  onPaneClick?(): void
  onNodeClick?(e: unknown, node: { id: string }): void
}
// The props the canvas was last drawn with, so a test can check the nodes it is given.
const canvas = vi.hoisted(() => ({ props: {} as CanvasProps }))
// The canvas needs a real layout engine; what it is given is checked through the page around it.
vi.mock("@xyflow/react", async original => ({ ...(await original<typeof import("@xyflow/react")>()), ReactFlow: (props: CanvasProps) => (canvas.props = props) && <div data-canvas><i data-pane onClick={props.onPaneClick} /><i data-node onClick={() => props.onNodeClick?.(undefined, { id: "n" })} /><i data-outputs-card onClick={() => props.onNodeClick?.(undefined, { id: "__outputs" })} />{props.nodes?.filter(n => n.type === "note").map(n => { const Note = props.nodeTypes!.note!; return <Note key={n.id} {...n} /> })}</div>, Background: () => null, Controls: () => null, MiniMap: () => null }))

describe("EditorPage", () => {
  let host: HTMLElement
  let root: Root
  const onFlow = vi.fn<(id: string | undefined) => void>()

  async function show(flowId?: string) {
    await act(async () => root.render(
      <ReactFlowProvider><EditorPage flowId={flowId} onFlow={onFlow} nav={<b data-nav />} /></ReactFlowProvider>,
    ))
  }

  const picker = () => host.querySelector<HTMLButtonElement>("[role=combobox][aria-label=Flow]")!
  const button = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent === text)!

  const viewTab = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("[role=tab]")].find(t => t.textContent!.startsWith(label))!
  const press = (key: string, on: EventTarget = window) => act(async () => { on.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })) })

  beforeEach(() => {
    host = document.createElement("div")
    root = createRoot(host)
    onFlow.mockClear()
    flow.mockClear()
    localStorage.clear()
  })
  afterEach(() => act(() => root.unmount()))

  it("reports a reference to a field the source's output schema doesn't declare", async () => {
    const reads: Flow = {
      ...flowNamed("a"),
      nodes: [
        { id: "start", label: "Start", x: 0, y: 0, join: "any", type: "trigger", source: "manual", config: {} },
        { id: "pr", label: "PR", x: 0, y: 0, join: "any", type: "store", adapter: "git", op: "pr", args: {} },
        { id: "say", label: "Say", x: 0, y: 0, join: "any", type: "script", cmd: ["echo", "{{nodes.pr.output.headSHA}}"] },
        { id: "end", label: "End", x: 0, y: 0, join: "any", type: "end" },
      // The schema fills in the rest when the page validates it.
      ] as Flow["nodes"],
      edges: [{ id: "s-p", from: { node: "start", port: "out" }, to: { node: "pr", port: "in" } }, { id: "p-s", from: { node: "pr", port: "out" }, to: { node: "say", port: "in" } }, { id: "s-e", from: { node: "say", port: "out" }, to: { node: "end", port: "in" } }],
    }
    flow.mockResolvedValueOnce({ ok: true, flow: reads })
    await show("a")

    expect(host.textContent).toContain("Say cmd.1 nodes.pr.output has no \"headSHA\"; it has: headSha")
    const start = [...host.querySelectorAll("button")].find(b => b.textContent === "Start Run")!
    expect(start.disabled).toBe(true)
    expect(start.closest("[title]")?.getAttribute("title")).toMatch(/^Fix the Flow's \d+ issues? before starting a Run$/)
  })

  it("shows the tabs right after the brand", async () => {
    await show("a")
    expect(host.querySelector('header > svg[aria-label="fl0"]')?.nextElementSibling?.hasAttribute("data-nav")).toBe(true)
  })

  it("opens the first Flow when the URL names none, and reports it", async () => {
    await show()
    expect(picker().dataset.value).toBe("a")
    expect(onFlow.mock.calls).toEqual([["a"]])
  })

  it("opens the Flow the URL names, not the first", async () => {
    await show("b")
    expect(picker().dataset.value).toBe("b")
    expect(flow.mock.calls.map(c => c[0])).toEqual(["b"])
  })

  it("opens the Flow last open when the URL names none, or the first when that one has gone", async () => {
    await show("b")
    act(() => root.unmount())
    root = createRoot(host)
    onFlow.mockClear()
    await show()
    expect(onFlow).toHaveBeenLastCalledWith("b")

    act(() => root.unmount())
    root = createRoot(host)
    localStorage.setItem("fl0.lastFlow", "gone")
    await show()
    expect(onFlow).toHaveBeenLastCalledWith("a")
  })

  it("follows the URL to another Flow, as on back and forward", async () => {
    await show("a")
    await show("b")
    expect(picker().dataset.value).toBe("b")
  })

  it("reports the Flow picked, without loading the one the URL still names", async () => {
    await show("a")
    flow.mockClear()
    await act(async () => {
      picker().click()
    })
    await act(async () => host.querySelector<HTMLElement>("[role=option][data-value=b]")!.click())
    expect(onFlow).toHaveBeenLastCalledWith("b")

    await show("b")
    expect(flow.mock.calls.map(c => c[0])).toEqual(["b"])
    expect(picker().dataset.value).toBe("b")
  })

  it("reports a new Flow as no Flow, then its id on the first save", async () => {
    await show("a")
    await act(async () => host.querySelector<HTMLElement>("[aria-label='New Flow']")!.click())
    expect(onFlow).toHaveBeenLastCalledWith(undefined)

    await show()
    expect(picker().dataset.value).toBe("")
    expect(flow).toHaveBeenCalledTimes(1)

    await act(async () => saved(flowNamed("fresh")))
    expect(onFlow).toHaveBeenLastCalledWith("fresh")
  })

  it("offers a new Flow or a new Subflow, and marks a Subflow with a badge and Test run", async () => {
    await show("a")
    const menu = host.querySelector<HTMLElement>("[data-new-menu]")!
    expect([...menu.querySelectorAll("li button")].map(b => b.textContent)).toEqual(["Flow", "Subflow"])
    expect(host.querySelector("[data-subflow-badge]")).toBeNull()

    await act(async () => host.querySelector<HTMLElement>("[aria-label='New Subflow']")!.click())
    expect(onFlow).toHaveBeenLastCalledWith(undefined)
    await show()
    expect(picker().textContent).toBe("New Subflow")
    expect(host.querySelector("[data-subflow-badge]")!.textContent).toBe("Subflow")
    expect(button("Test run")).toBeDefined()

    await act(async () => host.querySelector<HTMLElement>("[aria-label='New Flow']")!.click())
    expect(picker().textContent).toBe("New Flow")
    expect(host.querySelector("[data-subflow-badge]")).toBeNull()
  })

  it("opens the Flow panel when the Outputs card is clicked", async () => {
    await show("a")
    await act(async () => host.querySelector<HTMLElement>("[data-node]")!.click())
    expect(host.querySelector("[data-inspector]")!.getAttribute("data-inspector")).toBe("n")
    await act(async () => host.querySelector<HTMLElement>("[data-outputs-card]")!.click())
    expect(host.querySelector("[data-inspector]")!.getAttribute("data-inspector")).toBe("flow")
  })

  it("keeps the Outputs card's measured size, so the canvas doesn't hide it again", async () => {
    await show("a")
    await act(async () => host.querySelector<HTMLElement>("[aria-label='New Subflow']")!.click())
    await show()
    const card = () => canvas.props.nodes!.find(n => n.id === "__outputs")!
    expect(card()).toBeDefined()
    await act(async () => canvas.props.onNodesChange!({ toArray: () => [{ type: "dimensions", id: "__outputs", dimensions: { width: 180, height: 60 } }] }))
    expect(card().measured).toEqual({ width: 180, height: 60 })
  })

  it("counts a required input a subflow Node doesn't give as an issue, as the server would refuse it", async () => {
    const child = { id: "check", name: "Check", ok: true, enabled: true, kind: "subflow", inputs: [{ key: "ticket", type: "string", required: true }], outputs: [] }
    flows.mockImplementation(async () => [...list, child] as typeof list)
    const parent = { ...flowNamed("a"), nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 }, { id: "run", type: "subflow", label: "Run", flow: "check", input: {}, x: 0, y: 0 }], edges: [{ id: "e", from: { node: "start", port: "out" }, to: { node: "run", port: "in" } }] } as Flow
    flow.mockResolvedValueOnce({ ok: true, flow: parent })
    await show("a")
    expect(host.querySelector("[role=alert]")?.textContent).toContain("needs input ticket")
    flows.mockImplementation(async () => list)
  })

  it("goes back to the canvas for a new Flow, and stays there once it is saved", async () => {
    await show("a")
    await act(async () => viewTab("Versions").click())
    expect(host.querySelector("[data-versions]")).not.toBeNull()

    await act(async () => host.querySelector<HTMLElement>("[aria-label='New Flow']")!.click())
    await show()
    const onCanvas = () => {
      expect(host.querySelector("[data-versions]")).toBeNull()
      expect(viewTab("Canvas").getAttribute("aria-selected")).toBe("true")
      expect(viewTab("Versions").getAttribute("aria-selected")).toBe("false")
    }
    onCanvas()

    await act(async () => saved(flowNamed("fresh")))
    await show("fresh")
    onCanvas()
  })

  it("shows no Run over the canvas", async () => {
    await show("a")
    expect(host.querySelector("[aria-label^=Run]")).toBeNull()
    expect(host.querySelector(".steps")).toBeNull()
  })

  it("leaves the URL alone when the list of Flows arrives after the page was left", async () => {
    let arrive = (_: typeof list) => {}
    flows.mockImplementationOnce(() => new Promise(r => { arrive = r }))
    await show()
    await act(async () => root.unmount())
    await act(async () => arrive(list))
    expect(onFlow).not.toHaveBeenCalled()
    root = createRoot(host)
  })

  const inspector = () => host.querySelector<HTMLElement>("[data-inspector]")

  it("closes the inspector by selecting nothing, and opens it when the canvas, a Node or another Flow is picked", async () => {
    await show("a")
    expect(inspector()!.dataset.inspector).toBe("flow")

    const close = () => act(async () => inspector()!.click())
    await close()
    expect(inspector()).toBeNull()

    await act(async () => host.querySelector<HTMLElement>("[data-pane]")!.click())
    expect(inspector()!.dataset.inspector).toBe("flow")

    await close()
    await act(async () => host.querySelector<HTMLElement>("[data-node]")!.click())
    expect(inspector()!.dataset.inspector).toBe("n")

    await close()
    await show("b")
    expect(inspector()!.dataset.inspector).toBe("flow")
  })

  it("switches between Canvas and Versions with C and V, but not while typing, and drops the canvas's tools on Versions", async () => {
    document.body.append(host)
    await show("a")
    expect(button("Tidy")).toBeDefined()

    await press("v", picker())
    expect(viewTab("Canvas").getAttribute("aria-selected")).toBe("true")

    await press("v")
    expect(viewTab("Versions").getAttribute("aria-selected")).toBe("true")
    expect(button("Tidy")).toBeUndefined()

    await press("c")
    expect(viewTab("Canvas").getAttribute("aria-selected")).toBe("true")
    host.remove()
  })

  it("has no Versions for a Flow never saved, by click or key", async () => {
    await show("a")
    await act(async () => host.querySelector<HTMLElement>("[aria-label='New Flow']")!.click())
    expect(viewTab("Versions").disabled).toBe(true)

    await press("v")
    expect(viewTab("Canvas").getAttribute("aria-selected")).toBe("true")
    expect(host.querySelector("[aria-label=Draft]")!.textContent).toContain("Unsaved")
  })

  describe("notes", () => {
    const notes = () => canvas.props.nodes!.filter(n => n.type === "note")
    const noteOf = () => (notes()[0]?.data as { note: { id: string; width: number; height: number; x: number; y: number; text: string; color?: string } } | undefined)?.note
    const change = (...changes: object[]) => act(async () => canvas.props.onNodesChange!({ toArray: () => changes }))
    const key = (k: string, shift = false) => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: k, metaKey: true, shiftKey: shift, bubbles: true })) })
    const addNote = async () => {
      await show("a")
      await act(async () => host.querySelector<HTMLButtonElement>("[data-add-note]")!.click())
    }

    it("adds a yellow note from the Palette, which undo takes away again", async () => {
      await addNote()
      expect(noteOf()).toMatchObject({ id: "note", width: 320, height: 200, color: "yellow" })
      expect(canvas.props.nodes![0]!.id).toBe("note:note")
      expect(host.querySelector("[data-inspector]")!.getAttribute("data-kind")).toBe("note")
      await key("z")
      expect(notes()).toEqual([])
      await key("z", true)
      expect(noteOf()).toBeDefined()
    })

    it("resizes from an edge as one step, moving it when the left edge moves", async () => {
      await addNote()
      const { x } = noteOf()!
      await change({ type: "position", id: "note:note", position: { x: x - 100, y: 0 } }, { type: "dimensions", id: "note:note", dimensions: { width: 420, height: 200 }, resizing: true })
      await change({ type: "dimensions", id: "note:note", dimensions: { width: 660, height: 270 }, resizing: true })
      await change({ type: "dimensions", id: "note:note", dimensions: { width: 660, height: 270 }, resizing: false })
      expect(noteOf()).toMatchObject({ width: 660, height: 270, x: x - 100 })
      await key("z")
      expect(noteOf()).toMatchObject({ width: 320, height: 200, x })
    })

    it("moves a note by drag, snapped, as one step that leaves the Nodes alone", async () => {
      await addNote()
      await change({ type: "position", id: "note:note", position: { x: 101, y: 50 }, dragging: true })
      await change({ type: "position", id: "note:note", position: { x: 203, y: 97 }, dragging: true })
      await act(async () => canvas.props.onNodeDragStop!())
      expect(noteOf()).toMatchObject({ x: 208, y: 96 })
      await key("z")
      expect(noteOf()!.x).not.toBe(208)
    })

    it("keeps the opposite edge fixed when the left edge moves off the grid, through undo and redo", async () => {
      await addNote()
      const { x, y, width } = noteOf()!
      await change({ type: "position", id: "note:note", position: { x: x + 5, y }, dragging: false }, { type: "dimensions", id: "note:note", dimensions: { width: width - 5, height: 200 }, resizing: true })
      await change({ type: "dimensions", id: "note:note", dimensions: { width: width - 5, height: 200 }, resizing: false })
      expect(noteOf()).toMatchObject({ x: x + 5, width: width - 5 })
      await key("z")
      expect(noteOf()).toMatchObject({ x, width })
      await key("z", true)
      expect(noteOf()!.x + noteOf()!.width).toBe(x + width)
    })

    it("makes each arrow-key nudge its own step, apart from a later drag", async () => {
      await addNote()
      const { x, y } = noteOf()!
      await change({ type: "position", id: "note:note", position: { x: x + 16, y }, dragging: false })
      await change({ type: "position", id: "note:note", position: { x: x + 32, y }, dragging: false })
      await change({ type: "position", id: "note:note", position: { x: x + 96, y }, dragging: true })
      await act(async () => canvas.props.onNodeDragStop!())
      expect(noteOf()!.x).toBe(x + 96)
      await key("z")
      expect(noteOf()!.x).toBe(x + 32)
      await key("z")
      expect(noteOf()!.x).toBe(x + 16)
    })

    it("drops the empty-canvas prompt once a Flow has a note", async () => {
      await show("a")
      expect(host.textContent).toContain("Drag a trigger from the palette to start.")
      await act(async () => host.querySelector<HTMLButtonElement>("[data-add-note]")!.click())
      expect(host.textContent).not.toContain("Drag a trigger from the palette to start.")
    })

    it("moves two selected notes in one drag as one undo step", async () => {
      await addNote()
      await act(async () => host.querySelector<HTMLButtonElement>("[data-add-note]")!.click())
      const start = notes().map(n => (n.data as { note: { id: string; x: number; y: number } }).note)
      for (const step of [16, 32, 48]) {
        await change(...start.map(n => ({ type: "position", id: `note:${n.id}`, position: { x: n.x + step, y: n.y }, dragging: true })))
      }
      await act(async () => canvas.props.onNodeDragStop!())
      expect(notes().map(n => (n.data as { note: { x: number } }).note.x)).toEqual(start.map(n => n.x + 48))
      await key("z")
      expect(notes().map(n => (n.data as { note: { x: number; y: number } }).note)).toEqual(start)
    })

    it("edits the text in place as one undo step, which redo puts back", async () => {
      await addNote()
      const before = noteOf()!.text
      await act(async () => host.querySelector("[data-note]")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })))
      const area = host.querySelector("textarea")!
      for (const text of ["# T", "# Ti", "# Title\n\n- a"]) {
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text)
          area.dispatchEvent(new Event("input", { bubbles: true }))
        })
      }
      await act(async () => area.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
      expect(noteOf()!.text).toBe("# Title\n\n- a")
      await key("z")
      expect(noteOf()!.text).toBe(before)
      await key("z", true)
      expect(noteOf()!.text).toBe("# Title\n\n- a")
    })

    it("removes a selected note with Delete, as one step", async () => {
      await addNote()
      await act(async () => canvas.props.onDelete!({ nodes: [{ id: "note:note" }], edges: [] }))
      expect(notes()).toEqual([])
      await key("z")
      expect(notes()).toHaveLength(1)
    })

    it("colours a note from the Inspector's chips, which undo restores", async () => {
      await addNote()
      await act(async () => host.querySelector<HTMLButtonElement>("[data-red]")!.click())
      expect(noteOf()!.color).toBe("red")
      await key("z")
      expect(noteOf()!.color).toBe("yellow")
    })

    it("opens the Inspector on a note when it is clicked", async () => {
      await addNote()
      await act(async () => canvas.props.onPaneClick!())
      await act(async () => canvas.props.onNodeClick!(undefined, { id: "note:note" }))
      expect(host.querySelector("[data-inspector]")!.getAttribute("data-inspector")).toBe("note")
    })
  })
})
