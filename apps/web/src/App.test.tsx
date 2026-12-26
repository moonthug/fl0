// @vitest-environment happy-dom
import { act, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Part } from "./lib/attempts.ts"
import type { FlowsView, RunsFilter, RunTab } from "./lib/route.ts"
import type { Folder } from "./lib/folder.ts"
import type { RunSummary } from "./lib/runLog.ts"
import { App } from "./App.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const run = (id: string, status: string): RunSummary => ({ id, flowId: "f", flowVersion: 1, status, startedAt: "2026-12-17T10:00:00.000Z" })

let runs: RunSummary[] = []
let folder: Folder | undefined
let editor: { flowId?: string; onFlow(id: string | undefined): void } | undefined
let flowsPage: { view: FlowsView; onView(view: FlowsView): void } | undefined
let runsPage: { filter?: RunsFilter; runId?: string; compare?: [string, string]; tab?: RunTab; onTab(tab: RunTab | undefined): void; onNode(node: string | undefined, at?: { attempt?: number; part: Part }): void; onFilter(filter: RunsFilter | undefined): void; onSelect(id: string | undefined): void; onCompare(ids: [string, string] | undefined): void } | undefined

vi.mock("./lib/useRuns.ts", () => ({ useRuns: () => ({ runs, loading: false }) }))
vi.mock("./lib/useFolder.ts", () => ({ useFolder: () => folder }))
vi.mock("./components/HumanQuestions.tsx", () => ({ HumanQuestions: () => <i data-questions /> }))
vi.mock("./pages/EditorPage.tsx", () => ({
  EditorPage: (props: { flowId?: string; onFlow(id: string | undefined): void; nav: ReactNode }) => {
    editor = props
    return <main data-page="editor">{props.nav}</main>
  },
}))
vi.mock("./pages/FlowsPage.tsx", () => ({
  FlowsPage: (props: { view: FlowsView; onView(view: FlowsView): void; nav: ReactNode }) => {
    flowsPage = props
    return <main data-page="flows">{props.nav}</main>
  },
}))
vi.mock("./pages/RunsPage.tsx", () => ({
  RunsPage: (props: { runId?: string; compare?: [string, string]; tab?: RunTab; onTab(tab: RunTab | undefined): void; onNode(node: string | undefined, at?: { attempt?: number; part: Part }): void; onFilter(filter: RunsFilter | undefined): void; onSelect(id: string | undefined): void; onCompare(ids: [string, string] | undefined): void; nav: ReactNode }) => {
    runsPage = props
    return <main data-page="runs">{props.nav}</main>
  },
}))

describe("App", () => {
  let host: HTMLElement
  let unmount = () => {}

  function mount(hash: string) {
    location.hash = hash
    const root = createRoot(host)
    act(() => root.render(<App />))
    unmount = () => act(() => root.unmount())
  }

  // Sent by hand as well, since not every happy-dom sends hashchange itself; the second one changes nothing.
  const settle = () => act(() => void window.dispatchEvent(new Event("hashchange")))
  const page = () => host.querySelector("main")?.dataset.page
  const tab = (i: number) => host.querySelectorAll<HTMLButtonElement>("[role=tab]")[i]!

  beforeEach(() => {
    host = document.createElement("div")
    runs = []
    folder = undefined
    editor = flowsPage = runsPage = undefined
  })
  afterEach(() => unmount())

  it("opens on the Flows page, set as the URL says", () => {
    for (const hash of ["", "#flows", "#/flows"]) {
      mount(hash)
      expect(page()).toBe("flows")
      expect(flowsPage?.view).toEqual({})
      unmount()
    }

    mount("#flows?days=7&flow=f1")
    expect(flowsPage?.view).toEqual({ days: "7", flow: "f1" })
  })

  it("opens the Editor on the Flow the URL names, by its address or the one from before the Flows page", () => {
    for (const hash of ["#editor-f1", "#/flows/f1"]) {
      mount(hash)
      expect(page()).toBe("editor")
      expect(editor?.flowId).toBe("f1")
      unmount()
    }
  })

  it("keeps the list's settings in the URL without adding to the history, and comes back to them", () => {
    mount("#flows")
    const entries = history.length
    act(() => flowsPage!.onView({ days: "7", sort: "runs" }))
    expect(location.hash).toBe("#flows?days=7&sort=runs")
    expect(history.length).toBe(entries)

    act(() => tab(2).click())
    settle()
    act(() => tab(0).click())
    settle()
    expect(location.hash).toBe("#flows?days=7&sort=runs")
  })

  it("keeps the Runs page's filter while a Run is picked", () => {
    mount("#/runs?flow=f1")
    expect(runsPage?.filter).toEqual({ flow: "f1" })
    act(() => runsPage!.onSelect("r7"))
    settle()
    expect(location.hash).toBe("#/runs/r7?flow=f1")
  })

  it("drops the Node to open, which belongs to one Run, when another Run is picked or none", () => {
    mount("#/runs/r1?level=warn&q=x&nodeType=agent&node=build")
    act(() => runsPage!.onSelect("r7"))
    settle()
    expect(location.hash).toBe("#/runs/r7?level=warn&nodeType=agent&q=x")

    act(() => runsPage!.onSelect(undefined))
    settle()
    expect(location.hash).toBe("#/runs?level=warn&nodeType=agent&q=x")
  })

  it("has no Logs tab", () => {
    mount("#/runs")
    expect([...host.querySelectorAll("[role=tab]")].map(t => t.textContent)).toEqual(["Flows", "Editor", "Runs"])
  })

  it("lands an old Logs link on the Runs page with no Run picked, its filters kept", () => {
    mount("#/logs?level=fail")
    expect(page()).toBe("runs")
    expect(runsPage?.runId).toBeUndefined()
    expect(runsPage?.filter).toEqual({ level: "fail" })
    expect(location.hash).toBe("#/runs?level=fail")
  })

  it("lands an old Logs link for a Run on that Run's Logs tab", () => {
    mount("#/logs?run=r9")
    expect(page()).toBe("runs")
    expect(runsPage?.runId).toBe("r9")
    expect(runsPage?.tab).toBeUndefined()
    expect(location.hash).toBe("#/runs/r9")
  })

  it("keeps the Logs filters when leaving the Runs page and coming back", () => {
    mount("#/runs?level=warn&q=x")
    act(() => tab(0).click())
    settle()
    act(() => tab(2).click())
    settle()
    expect(location.hash).toBe("#/runs?level=warn&q=x")
  })

  it("opens the Runs page on the Run the URL names", () => {
    mount("#/runs/r1")
    expect(page()).toBe("runs")
    expect(runsPage?.runId).toBe("r1")
  })

  it("keeps a Run's open Node in the URL, on the Logs tab and across tab switches, without adding to the history", () => {
    mount("#/runs/r1?node=build")
    expect(runsPage?.runId).toBe("r1")
    expect(runsPage?.tab).toBeUndefined()
    expect(runsPage?.filter?.node).toBe("build")

    act(() => runsPage!.onTab("flow"))
    expect(location.hash).toBe("#/runs/r1?node=build&tab=flow")
    const entries = history.length
    act(() => runsPage!.onNode("plan"))
    expect(location.hash).toBe("#/runs/r1?node=plan")
    expect(runsPage?.tab).toBeUndefined()
    act(() => runsPage!.onNode(undefined))
    expect(location.hash).toBe("#/runs/r1")
    expect(history.length).toBe(entries)
  })

  it("keeps the attempt and part picked in an open Node in the URL, and drops them with the Node", () => {
    mount("#/runs/r1?node=build&attempt=3&part=input")
    expect(runsPage?.filter).toEqual({ node: "build", attempt: 3, part: "input" })
    act(() => runsPage!.onNode("build", { attempt: 2, part: "output" }))
    expect(location.hash).toBe("#/runs/r1?node=build&attempt=2&part=output")
    act(() => runsPage!.onNode("plan"))
    expect(location.hash).toBe("#/runs/r1?node=plan")
    act(() => runsPage!.onNode("build", { attempt: 1, part: "process" }))
    act(() => runsPage!.onNode(undefined))
    expect(location.hash).toBe("#/runs/r1")
  })

  it("keeps the Run's other filters when a Node opens", () => {
    mount("#/runs/r1?flow=f1&level=fail")
    act(() => runsPage!.onNode("build"))
    expect(location.hash).toBe("#/runs/r1?flow=f1&level=fail&node=build")
  })

  it("keeps the questions on both pages", () => {
    mount("#/flows")
    expect(host.querySelector("[data-questions]")).not.toBeNull()
    unmount()

    mount("#/runs")
    expect(host.querySelector("[data-questions]")).not.toBeNull()
  })

  it("shows the server's folder before the tabs on every page", () => {
    folder = { name: "widgets", path: "~/widgets" }
    for (const hash of ["#flows", "#editor", "#/runs"]) {
      mount(hash)
      const badge = host.querySelector("[data-tip]")!
      expect(badge.getAttribute("data-tip")).toBe("~/widgets")
      expect(badge.textContent).toBe("widgets")
      expect(badge.nextElementSibling?.getAttribute("role")).toBe("tablist")
      unmount()
    }
  })

  it("badges the Runs tab with the Runs running or waiting", () => {
    runs = [run("a", "running"), run("b", "waiting"), run("c", "succeeded"), run("d", "stuck")]
    mount("#flows")
    expect(tab(2).textContent).toBe("Runs2")
  })

  it("fills in the Flow the editor opened without adding to the history", () => {
    mount("#editor")
    const entries = history.length
    act(() => editor!.onFlow("f1"))
    expect(location.hash).toBe("#editor-f1")
    expect(history.length).toBe(entries)
    expect(editor?.flowId).toBe("f1")
  })

  it("puts the Run picked in the URL", () => {
    mount("#/runs")
    act(() => runsPage!.onSelect("r7"))
    settle()
    expect(location.hash).toBe("#/runs/r7")
    expect(runsPage?.runId).toBe("r7")
  })

  it("comes back from a tab to the Flow and the Run that were showing", () => {
    mount("#editor-f2")
    act(() => tab(2).click())
    settle()
    expect(page()).toBe("runs")

    act(() => runsPage!.onSelect("r7"))
    settle()
    act(() => tab(1).click())
    settle()
    expect(location.hash).toBe("#editor-f2")

    act(() => tab(2).click())
    settle()
    expect(location.hash).toBe("#/runs/r7")
  })

  it("goes back from a compare to the Run that was open, and so does the Runs tab", () => {
    mount("#/runs/r7")
    act(() => runsPage!.onCompare(["r1", "r2"]))
    settle()
    expect(location.hash).toBe("#/runs/compare/r1/r2")
    expect(runsPage?.compare).toEqual(["r1", "r2"])

    act(() => runsPage!.onCompare(undefined))
    settle()
    expect(location.hash).toBe("#/runs/r7")

    act(() => runsPage!.onCompare(["r1", "r2"]))
    settle()
    act(() => tab(0).click())
    settle()
    act(() => tab(2).click())
    settle()
    expect(location.hash).toBe("#/runs/r7")
  })

  it("opens a compare on the tab its URL names, and keeps the compare when the tab changes", () => {
    mount("#/runs/compare/a/b?tab=flow")
    expect(runsPage?.compare).toEqual(["a", "b"])
    expect(runsPage?.tab).toBe("flow")

    act(() => runsPage!.onTab(undefined))
    settle()
    expect(location.hash).toBe("#/runs/compare/a/b")
    act(() => runsPage!.onTab("flow"))
    settle()
    expect(location.hash).toBe("#/runs/compare/a/b?tab=flow")
  })
})
