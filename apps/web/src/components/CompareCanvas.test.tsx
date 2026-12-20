// @vitest-environment happy-dom
import { ReactFlowProvider } from "@xyflow/react"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { diffFlows, type Flow } from "@fl0/graph"
import { bugFix, bugFixNext } from "../lib/versions.fixtures.ts"
import { CompareCanvas, marked, type Outcomes } from "./CompareCanvas.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../lib/api.ts", () => ({ api: { catalog: () => new Promise(() => {}) } }))

let host: HTMLDivElement
let unmount = () => {}
beforeEach(() => vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] }))
afterEach(() => {
  unmount()
  vi.useRealTimers()
})

async function mount(before: Flow, after: Flow, outcomes?: Outcomes) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<ReactFlowProvider><CompareCanvas diff={diffFlows(before, after)} before={before} after={after} beforeLabel="v1" afterLabel="v2" outcomes={outcomes} /></ReactFlowProvider>))
  unmount = () => { act(() => root.unmount()); host.remove() }
}

const mark = (id: string) => host.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"] [data-diff]`)
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })) })

describe("CompareCanvas", () => {
  it("marks the added, changed and removed Nodes, each in its own colours", async () => {
    await mount(bugFix(), bugFixNext())

    expect(mark("give-up")?.dataset.diff).toBe("added")
    expect(mark("give-up")?.className).toContain("border-success")
    expect(mark("give-up")?.textContent).toBe("＋")
    expect(mark("review")?.dataset.diff).toBe("changed")
    expect(mark("review")?.className).toContain("border-warning")
    expect(mark("review")?.textContent).toBe("～")
    expect(mark("lint")?.dataset.diff).toBe("removed")
    expect(mark("lint")?.className).toContain("border-error border-dashed opacity-60")
    expect(mark("lint")?.textContent).toBe("－")
    expect(mark("triage")).toBeNull()
  })

  it("draws removed Nodes and Edges beneath the newer version, out of the way of clicks", () => {
    const states = { nodes: { lint: "removed", review: "changed" }, edges: { "triage-lint": "removed" } } as const
    const view = marked(states)({
      nodes: [{ id: "lint", type: "step", position: { x: 0, y: 0 }, data: {} }, { id: "review", type: "step", position: { x: 0, y: 0 }, data: {} }],
      edges: [{ id: "triage-lint", source: "triage", target: "lint" }],
    } as never)
    const [lint, review] = view.nodes

    expect(lint).toMatchObject({ zIndex: -1, selectable: false, focusable: false })
    expect(lint!.className).toContain("pointer-events-none")
    expect(review!.zIndex).toBeUndefined()
    expect(view.edges[0]).toMatchObject({ zIndex: -1, selectable: false, focusable: false })
  })

  it("gives the Edges that came and went the stroke and glyph of their state", () => {
    const states = { nodes: {}, edges: { "review-give-up": "added", "triage-lint": "removed", "review-retry": "changed" } } as const
    const view = marked(states)({ nodes: [], edges: [
      { id: "review-give-up", source: "a", target: "b" },
      { id: "triage-lint", source: "a", target: "b" },
      { id: "review-retry", source: "a", target: "b", label: "no" },
      { id: "same", source: "a", target: "b", label: "yes" },
    ] })

    expect(view.edges.map(e => e.className)).toEqual([
      "[--xy-edge-stroke:var(--color-success)]",
      "[--xy-edge-stroke:var(--color-error)] [&_path]:[stroke-dasharray:6_4] opacity-60",
      "[--xy-edge-stroke:var(--color-warning)]",
      undefined,
    ])
    expect(view.edges.map(e => e.label)).toEqual(["＋", "－", "～ no", "yes"])
    expect(view.edges.map(e => e.labelStyle?.fill)).toEqual(["var(--color-success)", "var(--color-error)", "var(--color-warning)", undefined])
    expect(view.edges.slice(0, 3).every(e => e.labelShowBg)).toBe(true)
  })

  it("says how often Runs on each version ended at the picked Node", async () => {
    const row = (flowVersion: number, runs: number, review: number) => ({
      flowVersion, runs, statuses: { succeeded: runs - review, failed: review, stuck: 0, stopped: 0 }, endings: [{ nodeId: "review", runs: review, statuses: { failed: review } }],
      costUsd: { median: 1, p90: 1 }, durationMs: { median: 1, p90: 1 }, prs: { runs: 0, merged: 0, closed: 0, open: 0, unknown: 0 },
    })
    await mount(bugFix(), bugFixNext(), { before: row(1, 9, 6), after: row(2, 7, 2), smallSample: 10 })
    click(host.querySelector('.react-flow__node[data-id="review"]')!)
    const ended = host.querySelector('aside[aria-label="Changes"] [aria-label="Runs that ended here"]')!

    expect([...ended.querySelectorAll("li")].map(li => li.textContent)).toEqual(["v1: 6 of 9", "v2: 2 of 7"])
  })

  it("shows a changed Node's field changes when it is clicked", async () => {
    await mount(bugFix(), bugFixNext())
    click(host.querySelector('.react-flow__node[data-id="review"]')!)
    const panel = host.querySelector('aside[aria-label="Changes"]')!

    expect(panel.querySelector("h2")?.textContent).toBe("Review")
    expect(panel.textContent).toContain("prompt")
    expect(panel.querySelector('[data-op="add"] mark')?.textContent).toBe("every test.")
  })

  it("shows a short one-line prompt change as lines, with the changed word marked", async () => {
    const short = (prompt: string) => bugFix({ nodes: bugFix().nodes.map(n => (n.id === "triage" ? { ...n, prompt } : n)) as Flow["nodes"] })
    await mount(short("Fix the bug."), short("Fix the crash."))
    click(host.querySelector('.react-flow__node[data-id="triage"]')!)
    const panel = host.querySelector('aside[aria-label="Changes"]')!

    expect(panel.querySelector('[data-op="del"]')?.textContent).toContain("Fix the bug.")
    expect(panel.querySelector('[data-op="add"]')?.textContent).toContain("Fix the crash.")
    expect(panel.querySelector('[data-op="add"] mark')?.textContent).toBe("crash.")
  })

  it("shows a move only once layout changes are switched on", async () => {
    const moved = bugFix({ nodes: bugFix().nodes.map(n => (n.id === "lint" ? { ...n, x: 340 } : n)) })
    await mount(bugFix(), moved)

    expect(host.querySelectorAll("[data-diff]")).toHaveLength(0)
    click(host.querySelector('input[aria-label="Layout changes"]')!)
    expect(mark("lint")?.dataset.diff).toBe("changed")
  })

  it("draws the two versions side by side", async () => {
    await mount(bugFix(), bugFixNext())
    click(host.querySelector('button[aria-label="Side by side"]')!)

    expect(host.querySelectorAll(".react-flow")).toHaveLength(2)
  })

  it("marks what went on the older pane and what came on the newer one", async () => {
    await mount(bugFix(), bugFixNext())
    click(host.querySelector('button[aria-label="Side by side"]')!)
    const [older, newer] = [...host.querySelectorAll(".react-flow")]
    const state = (pane: Element, id: string) => pane.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"] [data-diff]`)?.dataset.diff

    expect([state(older!, "lint"), state(older!, "review")]).toEqual(["removed", "changed"])
    expect([state(newer!, "give-up"), state(newer!, "review"), state(newer!, "lint")]).toEqual(["added", "changed", undefined])
  })
})
