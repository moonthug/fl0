// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { NavTabs } from "./NavTabs.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const tabs = (html: string) => [...html.matchAll(/<button[^>]*class="([^"]*)"[^>]*aria-selected="(\w+)"[^>]*>(.*?)<\/button>/g)]
  .map(m => ({ on: m[1]!.includes("tab-active"), selected: m[2], text: m[3]!.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").trim() }))

describe("NavTabs", () => {
  it("shows Flows, Editor and Runs, with the current page's tab active, and no Logs tab", () => {
    expect(tabs(renderToStaticMarkup(<NavTabs page="runs" onGo={() => {}} />))).toEqual([
      { on: false, selected: "false", text: "Flows" },
      { on: false, selected: "false", text: "Editor" },
      { on: true, selected: "true", text: "Runs" },
    ])
  })

  it("badges Runs with how many are in progress", () => {
    const html = renderToStaticMarkup(<NavTabs page="flows" active={3} onGo={() => {}} />)
    expect(tabs(html)[2]!.text).toBe("Runs 3")
    expect(html.match(/badge/g)).toHaveLength(3)
  })

  it("badges Runs in red with how many need you, beside those in progress", () => {
    const html = renderToStaticMarkup(<NavTabs page="flows" active={3} needsYou={2} onGo={() => {}} />)
    expect(tabs(html)[2]!.text).toBe("Runs 3  2")
    expect(html).toMatch(/badge-error[^>]*>2</)
  })

  it("shows no badge when no Run is in progress", () => {
    expect(renderToStaticMarkup(<NavTabs page="flows" active={0} onGo={() => {}} />)).not.toContain("badge")
    expect(renderToStaticMarkup(<NavTabs page="flows" onGo={() => {}} />)).not.toContain("badge")
  })

  it("goes to the page of the tab clicked", () => {
    const onGo = vi.fn()
    const host = document.createElement("div")
    const root = createRoot(host)
    act(() => root.render(<NavTabs page="flows" onGo={onGo} />))

    act(() => host.querySelectorAll("button")[1]!.click())
    expect(onGo).toHaveBeenCalledWith("editor")
    act(() => root.unmount())
  })
})
