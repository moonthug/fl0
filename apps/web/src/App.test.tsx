// @vitest-environment happy-dom
import { act, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Folder } from "./lib/folder.ts"
import type { RunSummary } from "./lib/runLog.ts"
import { App } from "./App.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const run = (id: string, status: string): RunSummary => ({ id, flowId: "f", flowVersion: 1, status, startedAt: "2026-12-17T10:00:00.000Z" })

let runs: RunSummary[] = []
let folder: Folder | undefined
let editor: { flowId?: string; onFlow(id: string | undefined): void } | undefined
let runsPage: { runId?: string; compare?: [string, string]; onSelect(id: string | undefined): void; onCompare(ids: [string, string] | undefined): void } | undefined

vi.mock("./lib/useRuns.ts", () => ({ useRuns: () => ({ runs, loading: false }) }))
vi.mock("./lib/useFolder.ts", () => ({ useFolder: () => folder }))
vi.mock("./components/HumanQuestions.tsx", () => ({ HumanQuestions: () => <i data-questions /> }))
vi.mock("./pages/EditorPage.tsx", () => ({
  EditorPage: (props: { flowId?: string; onFlow(id: string | undefined): void; nav: ReactNode }) => {
    editor = props
    return <main data-page="flows">{props.nav}</main>
  },
}))
vi.mock("./pages/RunsPage.tsx", () => ({
  RunsPage: (props: { runId?: string; compare?: [string, string]; onSelect(id: string | undefined): void; onCompare(ids: [string, string] | undefined): void; nav: ReactNode }) => {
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
    editor = runsPage = undefined
  })
  afterEach(() => unmount())

  it("opens the editor on an empty URL, on the Flow the URL names if any", () => {
    mount("")
    expect(page()).toBe("flows")
    expect(editor?.flowId).toBeUndefined()
    unmount()

    mount("#/flows/f1")
    expect(editor?.flowId).toBe("f1")
  })

  it("opens the Runs page on the Run the URL names", () => {
    mount("#/runs/r1")
    expect(page()).toBe("runs")
    expect(runsPage?.runId).toBe("r1")
  })

  it("keeps the questions on both pages", () => {
    mount("#/flows")
    expect(host.querySelector("[data-questions]")).not.toBeNull()
    unmount()

    mount("#/runs")
    expect(host.querySelector("[data-questions]")).not.toBeNull()
  })

  it("shows the server's folder before the tabs on both pages", () => {
    folder = { name: "widgets", path: "~/widgets" }
    for (const hash of ["#/flows", "#/runs"]) {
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
    mount("#/flows")
    expect(tab(1).textContent).toBe("Runs2")
  })

  it("fills in the Flow the editor opened without adding to the history", () => {
    mount("#/flows")
    const entries = history.length
    act(() => editor!.onFlow("f1"))
    expect(location.hash).toBe("#/flows/f1")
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
    mount("#/flows/f2")
    act(() => tab(1).click())
    settle()
    expect(page()).toBe("runs")

    act(() => runsPage!.onSelect("r7"))
    settle()
    act(() => tab(0).click())
    settle()
    expect(location.hash).toBe("#/flows/f2")

    act(() => tab(1).click())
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
    act(() => tab(1).click())
    settle()
    expect(location.hash).toBe("#/runs/r7")
  })
})
