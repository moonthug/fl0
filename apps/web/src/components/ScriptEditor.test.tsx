// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { closeCompletion, currentCompletions } from "@codemirror/autocomplete"
import { language } from "@codemirror/language"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Flow, type FlowNode } from "@fl0/graph"
import { useFlowDraft, type FlowDraft } from "../lib/draft.ts"
import { Inspector } from "./Inspector.tsx"
import { TemplateEditor } from "./TemplateEditor.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../lib/api.ts", () => ({
  api: { catalog: async () => ({}), skills: async () => [], runs: async () => [], flows: async () => [] },
}))

const at = { label: "N", x: 0, y: 0 }
const flow = Flow.parse({
  id: "f", name: "F", version: 1, policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", source: "manual", ...at },
    { id: "push", type: "script", shell: "sh", script: "git push origin {{run.branch}}", ...at },
    { id: "check", type: "gate", shell: "bash", script: "make test", ...at },
    { id: "plain", type: "script", cmd: ["pnpm", "test"], ...at },
  ],
  edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "push", port: "in" } }],
})

let draft: FlowDraft
let unmount = () => {}
afterEach(() => unmount())

function Harness({ id }: { id: string }) {
  draft = useFlowDraft(flow)
  const noop = () => {}

  return <Inspector flow={draft.flow} issues={[]} selection={{ kind: "node", id }} flowIds={[]} updateFlow={draft.updateFlow} updateNode={draft.updateNode} updateEdge={draft.updateEdge} onSelect={noop} onClose={noop} />
}

async function render(id: string) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<Harness id={id} />))
  unmount = () => { act(() => root.unmount()); host.remove() }

  return host
}

const node = (id: string) => draft.flow.nodes.find(n => n.id === id) as FlowNode & { shell?: string; script?: string; cmd?: string[] }
const shellSelect = (host: HTMLElement) => host.querySelector<HTMLSelectElement>('select[aria-label="Shell"]')!
const scriptBox = (host: HTMLElement) => EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-content[aria-label="Script"]')!)!
const pause = () => new Promise(resolve => setTimeout(resolve, 150))

async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value)
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

async function typeInto(view: EditorView, text: string) {
  await act(async () => {
    closeCompletion(view)
    view.dispatch({ changes: { from: 0, to: view.state.doc.length } })
    for (const char of text) {
      const { head } = view.state.selection.main
      view.dispatch({ changes: { from: head, insert: char }, selection: { anchor: head + 1 }, userEvent: "input.type" })
    }
    await pause()
  })
}

describe.each([["script", "push", "sh"], ["gate", "check", "bash"]])("a %s node's command", (_, id, shell) => {
  it("shows a Shell and a Script, not the argument boxes", async () => {
    const host = await render(id)

    expect(shellSelect(host).value).toBe(shell)
    expect([...shellSelect(host).options].map(o => o.textContent)).toEqual(["sh", "bash", "node", "ts", "Program (no shell)"])
    expect(scriptBox(host).state.doc.toString()).toBe(node(id).script)
    expect(host.querySelector('[aria-label="Program"]')).toBeNull()
  })

  it("offers a suggestion for the Script, and for a program's arguments", async () => {
    const host = await render(id)

    expect(host.querySelector('[aria-label="Suggest a script"]')).not.toBeNull()
    await choose(shellSelect(host), "")
    expect(host.querySelector('[aria-label="Suggest a command"]')).not.toBeNull()
  })

  it("highlights and suggests {{…}} in the Script", async () => {
    const host = await render(id)
    const view = scriptBox(host)
    await typeInto(view, "echo {{run.branch}} {{nodes.nope.output}} {{")

    expect([...view.dom.querySelectorAll(".cm-template")].map(m => [m.textContent, m.classList.contains("cm-template-unknown")])).toEqual([["{{run.branch}}", false], ["{{nodes.nope.output}}", true]])
    expect(currentCompletions(view.state).map(c => c.label)).toContain("run")
  })

  it("commits an edit through the draft, which undo takes back", async () => {
    const host = await render(id)
    const before = node(id).script
    await typeInto(scriptBox(host), "echo hi")

    expect(node(id).script).toBe("echo hi")
    await act(async () => draft.undo())
    expect(node(id).script).toBe(before)
    expect(scriptBox(host).state.doc.toString()).toBe(before)
  })

  it("turns to a program's argument boxes, and back, through the draft", async () => {
    const host = await render(id)
    const before = node(id)
    await choose(shellSelect(host), "")

    expect(node(id)).toMatchObject({ cmd: before.shell === "sh" ? ["sh", "-c", 'git push origin "$1"', "sh", "{{run.branch}}"] : ["bash", "-c", "make test"] })
    expect(node(id).shell).toBeUndefined()
    expect(node(id).script).toBeUndefined()
    expect(host.querySelector('[aria-label="Program"]')).not.toBeNull()

    await choose(shellSelect(host), before.shell!)
    expect(node(id)).toMatchObject({ shell: before.shell, script: before.script })
    expect(node(id).cmd).toBeUndefined()

    // Edits to one node join one undo step until it loses focus, so undo takes back both switches.
    await choose(shellSelect(host), "")
    await act(async () => draft.undo())
    expect(node(id)).toMatchObject({ shell: before.shell, script: before.script })
    expect(node(id).cmd).toBeUndefined()
  })
})

describe("a program with no shell", () => {
  it("shows the per-argument editor", async () => {
    const host = await render("plain")

    expect(shellSelect(host).value).toBe("")
    expect(host.querySelector('[aria-label="Program"]')).not.toBeNull()
    expect(host.querySelector('.cm-content[aria-label="Script"]')).toBeNull()
  })

  it("starts an empty script when it can't read the program as one", async () => {
    const host = await render("plain")
    await choose(shellSelect(host), "sh")

    expect(node("plain")).toMatchObject({ shell: "sh", script: "" })
    expect(node("plain").cmd).toBeUndefined()
  })
})

const languageOf = (view: EditorView) => view.state.facet(language)?.name
// Highlighted tokens are spans with a class inside a line; a {{…}} mark alone is not one.
const tokens = (view: EditorView) => [...view.contentDOM.querySelectorAll(".cm-line span[class]")].filter(s => !s.classList.contains("cm-template"))

describe("a Script's highlighting", () => {
  it.each([["sh", "shell", "if true; then echo hi; fi"], ["bash", "shell", "if true; then echo hi; fi"], ["node", "javascript", "const a = 1"], ["ts", "typescript", "const a: number = 1"]])("highlights %s as %s", async (shell, name, script) => {
    const host = await render("push")
    await choose(shellSelect(host), shell)
    await typeInto(scriptBox(host), script)

    expect(languageOf(scriptBox(host))).toBe(name)
    expect(tokens(scriptBox(host)).length).toBeGreaterThan(0)
  })

  it("keeps a ts script through a switch to a program and back", async () => {
    const host = await render("push")
    await choose(shellSelect(host), "ts")
    await typeInto(scriptBox(host), "const v: string = {{run.branch}}")
    await choose(shellSelect(host), "")

    expect(node("push").cmd).toEqual(["node", "--input-type=module-typescript", "-e", "const v: string = process.argv[1]", "--", "{{run.branch}}"])
    await choose(shellSelect(host), "ts")
    expect(node("push")).toMatchObject({ shell: "ts", script: "const v: string = {{run.branch}}" })
  })

  it("keeps a ts script that reads process.argv another way through a switch to a program and back", async () => {
    const host = await render("push")
    await choose(shellSelect(host), "ts")
    await typeInto(scriptBox(host), "console.log(process.argv.length, {{run.branch}})")
    await choose(shellSelect(host), "")
    await choose(shellSelect(host), "ts")

    expect(node("push")).toMatchObject({ shell: "ts", script: "console.log(process.argv.length, {{run.branch}})" })
  })

  it("changes with the shell, in the same editor", async () => {
    const host = await render("check")
    const before = scriptBox(host)
    expect(languageOf(before)).toBe("shell")

    await choose(shellSelect(host), "ts")
    expect(scriptBox(host)).toBe(before)
    expect(languageOf(before)).toBe("typescript")
  })

  it("still marks a {{ref}} inside a string", async () => {
    const host = await render("check")
    const view = scriptBox(host)
    await typeInto(view, 'echo "{{run.branch}}" # {{run.id}}')

    expect([...view.dom.querySelectorAll(".cm-template")].map(m => m.textContent)).toEqual(["{{run.branch}}", "{{run.id}}"])
    expect(tokens(view).length).toBeGreaterThan(0)
  })

  it("is off in a template box with no language", async () => {
    const host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(<TemplateEditor id="p" label="Prompt" value="const a = 1" context={{ flow, nodeId: "push" }} onChange={() => {}} />))
    unmount = () => { act(() => root.unmount()); host.remove() }
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-content")!)!

    expect(view.state.facet(language)).toBeNull()
    expect(tokens(view)).toEqual([])
  })
})
