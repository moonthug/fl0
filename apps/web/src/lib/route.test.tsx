// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { formatRoute, nodeLink, parseRoute, useRoute, type Route } from "./route.ts"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe("parseRoute", () => {
  it.each<[string, Route]>([
    ["", { page: "flows", view: {} }],
    ["#", { page: "flows", view: {} }],
    ["#flows", { page: "flows", view: {} }],
    ["#/flows/", { page: "flows", view: {} }],
    ["#flows?days=7&sort=runs&reverse=1&q=pr&flow=f1", { page: "flows", view: { days: "7", sort: "runs", reverse: true, q: "pr", flow: "f1" } }],
    ["#flows?days=14&sort=bogus", { page: "flows", view: {} }],
    ["#editor", { page: "editor" }],
    ["#editor-ticket-to-pr", { page: "editor", flowId: "ticket-to-pr" }],
    // The Editor's address before the Flows page, in old links.
    ["#/flows/ticket-to-pr", { page: "editor", flowId: "ticket-to-pr" }],
    ["#/runs?flow=ticket-to-pr&ending=budget+spent", { page: "runs", filter: { flow: "ticket-to-pr", ending: "budget spent" } }],
    ["#/runs?ending=budget+spent", { page: "runs" }],
    ["#/runs?find=PROJ-4&status=failed,nonsense,running&days=7", { page: "runs", filter: { find: "PROJ-4", status: ["running", "failed"], days: "7" } }],
    ["#/runs", { page: "runs" }],
    ["#/runs/r1", { page: "runs", runId: "r1" }],
    ["#/runs/r1?tab=flow", { page: "runs", runId: "r1", tab: "flow" }],
    ["#/runs/r1?tab=logs", { page: "runs", runId: "r1" }],
    ["#/runs/r1?tab=timeline", { page: "runs", runId: "r1", tab: "timeline" }],
    ["#/runs/compare/a/b?tab=timeline", { page: "runs", compare: ["a", "b"] }],
    ["#/runs?tab=flow", { page: "runs" }],
    ["#/runs/r1?node=n2", { page: "runs", runId: "r1", filter: { node: "n2" } }],
    ["#/runs/r1?tab=flow&node=n2", { page: "runs", runId: "r1", tab: "flow", filter: { node: "n2" } }],
    ["#/runs/compare/a1/b2?node=n2", { page: "runs", compare: ["a1", "b2"] }],
    ["#/runs/a%2Fb%20c", { page: "runs", runId: "a/b c" }],
    ["#/runs/100%", { page: "runs", runId: "100%" }],
    ["#/runs/compare/a1/b%2F2", { page: "runs", compare: ["a1", "b/2"] }],
    ["#/runs/compare/a1", { page: "runs", runId: "compare" }],
    ["#/runs/compare/a/b?tab=flow", { page: "runs", compare: ["a", "b"], tab: "flow" }],
    ["#/runs/compare/a/b?tab=logs", { page: "runs", compare: ["a", "b"] }],
    ["#/settings/x", { page: "flows", view: {} }],
    ["#/runs?level=fail&nodeType=agent&q=PROJ&node=tests", { page: "runs", filter: { level: "fail", nodeType: "agent", q: "PROJ", node: "tests" } }],
    ["#/runs?level=bogus", { page: "runs" }],
    ["#/runs/r1?node=review&attempt=3&part=input", { page: "runs", runId: "r1", filter: { node: "review", attempt: 3, part: "input" } }],
    ["#/runs/r1?node=review&attempt=0&part=logs", { page: "runs", runId: "r1", filter: { node: "review" } }],
    ["#/runs/r1?node=review&attempt=1.5&part=output", { page: "runs", runId: "r1", filter: { node: "review", part: "output" } }],
    ["#/runs/r1?node=review&attempt=x", { page: "runs", runId: "r1", filter: { node: "review" } }],
    // An attempt and a part are a Node's, so without one they mean nothing.
    ["#/runs/r1?attempt=3&part=input", { page: "runs", runId: "r1" }],
    // The Logs page's addresses, from before it joined the Runs page, in old links.
    ["#/logs", { page: "runs" }],
    ["#/logs?flow=f&level=warn&nodeType=agent&q=x", { page: "runs", filter: { flow: "f", level: "warn", nodeType: "agent", q: "x" } }],
    ["#/logs?run=r1", { page: "runs", runId: "r1" }],
    ["#/logs?run=r1&level=fail&node=tests", { page: "runs", runId: "r1", filter: { level: "fail", node: "tests" } }],
    ["#/logs?flow=ticket-to-pr&nodeType=agent&q=PROJ-12&bogus=1", { page: "runs", filter: { flow: "ticket-to-pr", nodeType: "agent", q: "PROJ-12" } }],
  ])("reads %j", (hash, route) => {
    expect(parseRoute(hash)).toEqual(route)
  })
})

describe("formatRoute", () => {
  it.each<Route>([
    { page: "flows", view: {} },
    { page: "flows", view: { days: "all", sort: "name", reverse: true, q: "a & b", flow: "ticket-to-pr" } },
    { page: "editor" },
    { page: "editor", flowId: "ticket-to-pr" },
    { page: "runs", runId: "r1", filter: { flow: "ticket-to-pr", ending: "no edge out of a matched", days: "7" } },
    { page: "runs" },
    { page: "runs", runId: "a/b c" },
    { page: "runs", runId: "r1", tab: "flow" },
    { page: "runs", runId: "r1", tab: "timeline", filter: { flow: "ticket-to-pr" } },
    { page: "runs", runId: "r1", tab: "flow", filter: { flow: "ticket-to-pr" } },
    { page: "runs", runId: "r1", filter: { node: "build" } },
    { page: "runs", runId: "r1", tab: "flow", filter: { flow: "ticket-to-pr", node: "a/b c" } },
    { page: "runs", compare: ["a/1", "b 2"] },
    { page: "runs", filter: { flow: "ticket-to-pr", level: "warn", nodeType: "script", q: "out of tries & more", node: "code-review" } },
    { page: "runs", runId: "r1", filter: { flow: "ticket-to-pr", ending: "budget spent", days: "30", level: "fail" } },
    { page: "runs", compare: ["a", "b"], tab: "flow" },
    { page: "runs", runId: "r1", filter: { node: "review", attempt: 3, part: "input" } },
  ])("is read back by parseRoute: %j", route => {
    expect(parseRoute(formatRoute(route))).toEqual(route)
  })

  it("writes the Flow tab only, so a Run's Logs tab is its plain address", () => {
    expect(formatRoute({ page: "runs", runId: "abc", tab: "flow" })).toBe("#/runs/abc?tab=flow")
    expect(formatRoute({ page: "runs", runId: "abc" })).toBe("#/runs/abc")
    expect(formatRoute({ page: "runs", compare: ["a", "b"], tab: "flow" })).toBe("#/runs/compare/a/b?tab=flow")
    expect(formatRoute({ page: "runs", compare: ["a", "b"] })).toBe("#/runs/compare/a/b")
  })

  it("keeps the open Node in the query", () => {
    expect(formatRoute({ page: "runs", runId: "abc", filter: { node: "x y" } })).toBe("#/runs/abc?node=x+y")
  })

  it("links to a Node at an attempt and a part", () => {
    expect(nodeLink("r 1", "review", 3, "input")).toBe("#/runs/r%201?node=review&attempt=3&part=input")
    expect(nodeLink("r1", "review")).toBe("#/runs/r1?node=review")
  })

  it("keeps the Logs filters in the hash's query, so a filtered view is a link", () => {
    expect(formatRoute({ page: "runs", filter: { level: "fail", q: "x" } })).toBe("#/runs?level=fail&q=x")
  })

  it("gives the home page and the Editor their short addresses", () => {
    expect(formatRoute({ page: "flows", view: {} })).toBe("#flows")
    expect(formatRoute({ page: "editor", flowId: "ticket-to-pr" })).toBe("#editor-ticket-to-pr")
  })

  it("encodes an id, so it stays one part of the path", () => {
    expect(formatRoute({ page: "runs", runId: "a/b c" })).toBe("#/runs/a%2Fb%20c")
  })
})

describe("useRoute", () => {
  let seen: Route
  let go: (route: Route, replace?: boolean) => void
  let unmount = () => {}

  function Probe() {
    [seen, go] = useRoute()
    return null
  }

  function mount() {
    const root = createRoot(document.createElement("div"))
    act(() => root.render(<Probe />))
    unmount = () => act(() => root.unmount())
  }

  // happy-dom sends hashchange itself only on some versions, so the test sends it as a browser would.
  function hashTo(hash: string) {
    act(() => {
      location.hash = hash
      window.dispatchEvent(new Event("hashchange"))
    })
  }

  beforeEach(() => {
    location.hash = ""
  })
  afterEach(() => unmount())

  it("starts from the hash the page opened on", () => {
    location.hash = "#/runs/r1"
    mount()
    expect(seen).toEqual({ page: "runs", runId: "r1" })
  })

  it("follows the hash, as back and forward change it", () => {
    mount()
    hashTo("#/runs")
    expect(seen).toEqual({ page: "runs" })
    hashTo("#editor-f1")
    expect(seen).toEqual({ page: "editor", flowId: "f1" })
  })

  it("writes the hash when going somewhere", () => {
    mount()
    act(() => go({ page: "runs", runId: "r2" }))
    expect(location.hash).toBe("#/runs/r2")
  })

  it("replaces the history entry when asked, and shows the new Route at once", () => {
    mount()
    const entries = history.length
    act(() => go({ page: "editor", flowId: "f1" }, true))
    expect(location.hash).toBe("#editor-f1")
    expect(history.length).toBe(entries)
    expect(seen).toEqual({ page: "editor", flowId: "f1" })
  })

  it("swaps an old Logs link for the Runs address it now means, without adding to the history", () => {
    location.hash = "#/logs?flow=f"
    const entries = history.length
    mount()
    expect(location.hash).toBe("#/runs?flow=f")
    expect(history.length).toBe(entries)
    expect(seen).toEqual({ page: "runs", filter: { flow: "f" } })
  })

  it("swaps an old Logs link followed to, too", () => {
    mount()
    hashTo("#/logs?run=r1")
    expect(location.hash).toBe("#/runs/r1")
    expect(seen).toEqual({ page: "runs", runId: "r1" })
  })

  it("stops listening once unmounted", () => {
    mount()
    unmount()
    unmount = () => {}
    const before = seen
    location.hash = "#/runs"
    window.dispatchEvent(new Event("hashchange"))
    expect(seen).toBe(before)
  })
})
