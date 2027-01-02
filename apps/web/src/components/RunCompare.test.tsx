// @vitest-environment happy-dom
import { act, useState } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Attempt } from "../lib/attempts.ts"
import type { RunTab } from "../lib/route.ts"
import type { RunDetail, RunEventView } from "../lib/runLog.ts"
import { RunCompare } from "./RunCompare.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const details = new Map<string, RunDetail>()
const flow = { id: "ticket", name: "Ticket to PR", nodes: [{ id: "lint", label: "Lint" }, { id: "build", label: "Build" }, { id: "review", label: "Code review" }, { id: "pr", label: "Open PR" }], edges: [] }
vi.mock("../lib/api.ts", () => ({
  api: {
    run: (id: string) => (details.has(id) ? Promise.resolve(details.get(id)) : Promise.reject(new Error("no such Run"))),
    runFlow: () => Promise.resolve({ flow, exact: true }),
  },
}))
// The Events each Run's socket has sent so far, by Run id; none means the fetched snapshot stands.
const live = new Map<string, RunEventView[]>()
vi.mock("../lib/useRun.ts", () => ({
  useRun: (id: string) => ({ overlay: { runId: id }, events: live.get(id) ?? [] }),
}))
// Each Run's attempts at a Node, as its Node panel reads them, by Run id and Node id.
const attempts = new Map<string, Attempt[]>()
vi.mock("../lib/attempts.ts", async importOriginal => ({ ...(await importOriginal<typeof import("../lib/attempts.ts")>()), fetchAttempts: async (runId: string, nodeId: string) => attempts.get(`${runId}/${nodeId}`) ?? [] }))
const tried = (n: number, outcome: Attempt["outcome"], text: string): Attempt => ({ attempt: n, startedAt: at(0), input: { fields: { prompt: { template: "Review {{n}}", value: `Review ${n}`, refs: [] } } }, log: { entries: [{ kind: "text", text, at: at(1) }] }, outcome })
type CanvasProps = { run: { id: string }; viewport?: { x: number; y: number; zoom: number }; onViewportChange?(v: { x: number; y: number; zoom: number }): void; onPickNode?(id: string): void }
// The last props each canvas got, by Run id, so a test can pan one and see the other follow.
const canvases = new Map<string, CanvasProps>()
vi.mock("./RunCanvas.tsx", () => ({
  RunCanvas: (props: CanvasProps) => {
    canvases.set(props.run.id, props)
    return <div data-testid="canvas" data-zoom={props.viewport?.zoom}>{props.run.id}</div>
  },
}))

let seq = 0
const at = (s: number) => new Date(Date.UTC(2026, 11, 20, 9, 0, s)).toISOString()
const ev = (s: number, e: Record<string, unknown>) => ({ runId: "r", seq: seq++, at: at(s), ...e }) as RunEventView
const visit = (nodeId: string, from: number, to: number, costUsd: number, output: unknown = "ok") => [
  ev(from, { kind: "node.started", nodeId }),
  ev(to, { kind: "node.finished", nodeId, costUsd, output }),
]
const detail = (id: string, flowVersion: number, status: string, events: RunEventView[]): RunDetail =>
  ({ id, flowId: "ticket", flowVersion, status, startedAt: at(0), finishedAt: at(1000), events })

let host: HTMLDivElement
let unmount = () => {}
const onClose = vi.fn()
const onTab = vi.fn()

// Holds the tab as the app's URL would, so a switch shows.
function Harness({ ids, start }: { ids: [string, string]; start?: "flow" }) {
  const [tab, setTab] = useState<RunTab | undefined>(start)

  return <RunCompare ids={ids} tab={tab} onTab={t => { onTab(t); setTab(t) }} onClose={onClose} />
}

beforeEach(() => {
  onClose.mockReset()
  onTab.mockReset()
  canvases.clear()
  details.clear()
  live.clear()
  attempts.clear()
  attempts.set("a1b2c3d4/review", [tried(1, { kind: "finished", port: "out", output: "approved: true", costUsd: 0.6 }, "Looks fine.")])
  attempts.set("c3d4e5f6/review", [1, 2, 3].map(n => tried(n, { kind: "finished", port: "out", output: "approved: false", costUsd: 1.475 }, "Pages break.")).concat(tried(4, { kind: "failed", reason: "out of tries", costUsd: 0 }, "Gave up.")))
  details.set("a1b2c3d4", detail("a1b2c3d4", 17, "succeeded", [
    ...visit("lint", 0, 0, 0),
    ...visit("build", 0, 360, 1.9),
    ...visit("review", 400, 640, 0.6, "Reviewed.\nLooks fine.\napproved: true"),
    ...visit("pr", 700, 703, 0),
  ]))
  details.set("c3d4e5f6", detail("c3d4e5f6", 18, "failed", [
    ev(0, { kind: "node.started", nodeId: "lint" }),
    ev(0, { kind: "node.failed", nodeId: "lint", reason: "red" }),
    ...visit("build", 0, 540, 3.4),
    ...[0, 1, 2].flatMap(i => visit("review", 600 + i * 100, 650 + i * 100, 1.475, "Reviewed.\nPages break.\napproved: false")),
    ev(900, { kind: "node.started", nodeId: "review" }),
    ev(920, { kind: "node.log", nodeId: "review", entry: { kind: "text", text: "Gave up." } }),
    ev(950, { kind: "node.failed", nodeId: "review", reason: "out of tries", costUsd: 1.475 }),
  ]))
})
afterEach(() => {
  unmount()
  unmount = () => {}
})

async function mount(ids: [string, string] = ["a1b2c3d4", "c3d4e5f6"], start?: "flow") {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove() }
  rerender = () => act(async () => root.render(<Harness ids={ids} start={start} />))
  await rerender()
}
let rerender = async () => {}

const row = (label: string) => [...host.querySelectorAll("tbody tr[data-node]")].find(r => r.querySelector("th")?.textContent?.includes(label))!
const delta = (label: string) => row(label).querySelector("[data-delta]")!
const tabNamed = (name: string) => [...host.querySelectorAll<HTMLButtonElement>("[role=tab]")].find(t => t.textContent?.startsWith(name))!
const key = (k: string) => act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: k })))

describe("RunCompare", () => {
  it("heads the view with both Runs' id, version, status, time and cost", async () => {
    await mount()

    const a = host.querySelector("[data-run-header=a]")!.textContent
    expect(a).toContain("a1b2c3d4")
    expect(a).toContain("v17")
    expect(a).toContain("succeeded")
    expect(a).toContain("17m")
    expect(a).toContain("$2.50")
    const b = host.querySelector("[data-run-header=b]")!.textContent
    expect(b).toContain("c3d4e5f6")
    expect(b).toContain("v18")
    expect(b).toContain("failed")
  })

  it("opens on Logs, with a row per Node and what differs", async () => {
    await mount()

    expect(tabNamed("Logs").getAttribute("aria-selected")).toBe("true")
    expect(tabNamed("Flow").getAttribute("aria-selected")).toBe("false")
    expect([...host.querySelectorAll("thead th")].map(th => th.textContent?.trim())).toEqual(["Node", "Aa1b2c3d4v17", "Bc3d4e5f6v18", "Δ"])
    expect(host.querySelectorAll("tbody tr[data-node]")).toHaveLength(4)
    expect(host.querySelector("[data-testid=canvas]")).toBeNull()
  })

  it("ends the compare", async () => {
    await mount()
    act(() => [...host.querySelectorAll("button")].find(b => b.textContent?.includes("end compare"))!.click())

    expect(onClose).toHaveBeenCalled()
  })

  it("switches tabs with L and F", async () => {
    await mount()
    key("f")
    expect(onTab).toHaveBeenLastCalledWith("flow")
    expect(tabNamed("Flow").getAttribute("aria-selected")).toBe("true")
    key("l")
    expect(onTab).toHaveBeenLastCalledWith(undefined)
    expect(tabNamed("Logs").getAttribute("aria-selected")).toBe("true")
  })

  it("stacks both Runs' canvases on Flow, A above B", async () => {
    await mount(undefined, "flow")

    const stack = host.querySelector("[data-canvases]")!
    expect(stack.className).toContain("flex-col")
    expect([...stack.querySelectorAll("[data-pane]")].map(p => p.getAttribute("data-pane"))).toEqual(["a", "b"])
    expect([...stack.querySelectorAll("[data-testid=canvas]")].map(c => c.textContent)).toEqual(["a1b2c3d4", "c3d4e5f6"])
    expect(stack.querySelector("[data-pane=a]")!.textContent).toContain("a1b2c3d4 · v17")
  })

  it("opens a Node's row on Logs when it is clicked on a canvas", async () => {
    await mount(undefined, "flow")
    act(() => canvases.get("c3d4e5f6")!.onPickNode!("review"))

    expect(onTab).toHaveBeenLastCalledWith(undefined)
    expect(row("Code review").querySelector("button[aria-expanded]")!.getAttribute("aria-expanded")).toBe("true")
    expect(row("Code review").nextElementSibling!.querySelector("[aria-label='Node outputs']")).not.toBeNull()
  })

  it("marks a Node one Run reached and the other didn't", async () => {
    await mount()

    expect(row("Open PR").querySelector("[data-side=b]")!.textContent).toContain("not reached")
    expect(delta("Open PR").textContent).toContain("not reached in B")
  })

  it("marks extra visits and the cost difference", async () => {
    await mount()

    expect(row("Code review").querySelector("[data-side=b]")!.textContent).toContain("×4")
    expect(delta("Code review").textContent).toContain("3 more visits")
    expect(delta("Code review").className).toContain("text-error")
    expect(delta("Build").textContent).toContain("+$1.50")
  })

  it("says which Run failed when only the status differs", async () => {
    await mount()

    expect(delta("Lint").textContent).toContain("failed in B")
    expect(delta("Lint").className).toContain("text-error")
  })

  it("says when the Runs are on different versions, linking to compare them", async () => {
    await mount()

    const badge = host.querySelector("[data-versions]")!
    expect(badge.textContent).toContain("v17 ≠ v18")
    expect(badge.querySelector("a")!.getAttribute("href")).toBe("#editor-ticket")
  })

  it("has no version badge for two Runs of one version", async () => {
    details.set("c3d4e5f6", { ...details.get("c3d4e5f6")!, flowVersion: 17 })
    await mount()

    expect(host.querySelector("[data-versions]")).toBeNull()
  })

  const openReview = async () => {
    await mount()
    await act(async () => row("Code review").dispatchEvent(new MouseEvent("click", { bubbles: true })))

    return host.querySelector("[aria-label='Node outputs']")!
  }
  it("opens and closes a Node's outputs from the keyboard", async () => {
    await mount()
    const open = row("Code review").querySelector<HTMLButtonElement>("button[aria-expanded]")!
    expect(open.getAttribute("aria-expanded")).toBe("false")
    act(() => open.click())
    expect(host.querySelector("[aria-label='Node outputs']")).not.toBeNull()
    expect(row("Code review").querySelector("button[aria-expanded]")!.getAttribute("aria-expanded")).toBe("true")
    act(() => row("Code review").querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())
    expect(host.querySelector("[aria-label='Node outputs']")).toBeNull()
  })

  const press = (panel: Element, label: string) => {
    const button = [...panel.querySelectorAll("button")].find(b => b.textContent === label)!
    act(() => button.click())
  }

  it("pans and zooms both canvases together, and keeps where they look across tabs", async () => {
    await mount(undefined, "flow")
    const [a, b] = [...canvases.values()].slice(-2)
    expect(a!.viewport).toEqual(b!.viewport)

    act(() => a!.onViewportChange!({ x: 12, y: -3, zoom: 0.5 }))
    expect(canvases.get(b!.run.id)!.viewport).toEqual({ x: 12, y: -3, zoom: 0.5 })
    act(() => canvases.get(b!.run.id)!.onViewportChange!({ x: 1, y: 2, zoom: 2 }))
    expect(canvases.get(a!.run.id)!.viewport).toEqual({ x: 1, y: 2, zoom: 2 })

    key("l")
    key("f")
    expect([...host.querySelectorAll("[data-testid=canvas]")].map(c => c.getAttribute("data-zoom"))).toEqual(["2", "2"])
  })

  it("opens a Node's row to A's and B's Node panels side by side, keeping the other rows", async () => {
    const panel = await openReview()

    expect(row("Code review").nextElementSibling!.contains(panel)).toBe(true)
    expect(host.querySelectorAll("tbody tr[data-node]")).toHaveLength(4)
    const panels = [...panel.querySelectorAll("[data-node-panel]")]
    expect(panels).toHaveLength(2)
    expect(panel.querySelector("[data-side-panel=a]")!.textContent).toContain("a1b2c3d4")
    expect(panel.querySelector("[data-side-panel=a] [data-node-panel]")!.getAttribute("aria-label")).toBe("Code review, attempt 1")
    expect(panel.querySelector("[data-side-panel=b] [data-node-panel]")!.getAttribute("aria-label")).toBe("Code review, attempt 4")
  })

  it("keeps both panels on the same part", async () => {
    const panel = await openReview()
    const selected = (side: string) => panel.querySelector(`[data-side-panel=${side}] [role="tab"][aria-selected="true"]`)!.textContent
    expect(selected("a")).toContain("Output")
    expect(selected("b")).toContain("Output")

    const input = [...panel.querySelectorAll<HTMLElement>("[data-side-panel=a] [role=tab]")].find(t => t.textContent?.includes("Input"))!
    act(() => input.click())
    expect(selected("a")).toContain("Input")
    expect(selected("b")).toContain("Input")
    expect(panel.querySelector("[data-side-panel=b] [role=tabpanel]")!.textContent).toContain("Review 4")
    expect(panel.querySelector("[data-output-diff]")).toBeNull()
  })

  it("shows B's output diffed against A's under B's Output part", async () => {
    const panel = await openReview()
    const diff = panel.querySelector("[data-side-panel=b] [role=tabpanel] [data-output-diff]")!

    expect([...diff.querySelectorAll("[data-line=removed]")].map(l => l.textContent).join()).toContain("Looks fine.")
    expect(diff.querySelector("[data-line=added]")!.textContent).toContain("Gave up.")
    expect(panel.querySelector("[data-side-panel=a] [data-output-diff]")).toBeNull()
  })

  it("diffs each Run's last visit, its badge and its words from that same visit", async () => {
    const panel = await openReview()
    const head = (side: string) => panel.querySelector(`[data-visit-head=${side}]`)!.textContent

    expect(head("a")).toContain("visit 1 of 1")
    expect(head("b")).toContain("visit 4 of 4")
    expect(head("b")).toContain("out of tries")
    expect(panel.querySelector("[data-output-diff]")!.textContent).toContain("latest attempt of each")
  })

  it("says a visit has no output under Output fields, with why", async () => {
    const panel = await openReview()
    press(panel.querySelector("[data-output-diff]")!, "Output fields")

    expect(panel.querySelector("[data-output-diff] [data-no-output=b]")!.textContent).toContain("no output · out of tries")
    expect(panel.querySelector("[data-output-diff]")!.textContent).toContain("approved: true")
  })

  it("diffs the attempts the panels show, an earlier one picked in B included", async () => {
    const panel = await openReview()
    const diff = () => panel.querySelector("[data-output-diff]")!
    expect(diff().querySelector("[aria-label=Visit]")).toBeNull()
    const chip = [...panel.querySelectorAll<HTMLButtonElement>("[data-side-panel=b] [aria-label=Attempt] button")].find(b => b.textContent?.endsWith(" 1"))!
    act(() => chip.click())

    expect(panel.querySelector("[data-side-panel=b] [data-node-panel]")!.getAttribute("aria-label")).toBe("Code review, attempt 1")
    expect(diff().querySelector("[data-visit-head=b]")!.textContent).toContain("visit 1 of 4")
    expect(diff().querySelector("[data-visit-head=a]")!.textContent).toContain("visit 1 of 1")
    expect(diff().querySelector("[data-line=removed]")!.textContent).toContain("Looks fine.")
    expect(diff().querySelector("[data-line=added]")!.textContent).toContain("Pages break.")
    expect(diff().querySelector("[data-line=same]")!.textContent).toContain("Reviewed.")
  })

  it("says a Run that never reached the Node didn't, in its panel", async () => {
    const panel = await openReview()
    expect(panel.querySelector("[data-side-panel=a]")!.textContent).not.toContain("Not reached in this Run.")
    await act(async () => row("Open PR").dispatchEvent(new MouseEvent("click", { bubbles: true })))
    expect(host.querySelector("[aria-label='Node outputs'] [data-side-panel=b]")!.textContent).toContain("Not reached in this Run.")
  })

  it("won't compare Runs of two different Flows", async () => {
    details.set("c3d4e5f6", { ...details.get("c3d4e5f6")!, flowId: "other" })
    await mount()
    expect(host.querySelector("[role=alert]")!.textContent).toContain("different Flows")
    expect(host.querySelector("table")).toBeNull()
  })

  it("labels the version badge by hash when the version numbers match", async () => {
    details.set("a1b2c3d4", { ...details.get("a1b2c3d4")!, flowVersion: 1, flowHash: "a1b2c3aaaa" })
    details.set("c3d4e5f6", { ...details.get("c3d4e5f6")!, flowVersion: 1, flowHash: "d4e5f6bbbb" })
    await mount()
    expect(host.querySelector("[data-versions]")!.textContent).toContain("v1 · a1b2c3 ≠ d4e5f6")
  })

  it("says why a Run can't be compared", async () => {
    await mount(["a1b2c3d4", "gone"])

    expect(host.querySelector("[role=alert]")!.textContent).toContain("no such Run")
  })

  it("follows a live Run's Events after the compare view opens", async () => {
    const started = [...visit("lint", 0, 0, 0), ev(0, { kind: "node.started", nodeId: "build" })]
    details.set("c3d4e5f6", { ...detail("c3d4e5f6", 18, "running", started), finishedAt: undefined })
    await mount()
    expect(row("Build").querySelector("[data-side=b] [role=img]")!.getAttribute("aria-label")).toBe("running")

    live.set("c3d4e5f6", [...started, ev(540, { kind: "node.finished", nodeId: "build", costUsd: 3.4, output: "ok" }), ev(541, { kind: "run.finished", status: "succeeded" })])
    await rerender()

    const b = row("Build").querySelector("[data-side=b]")!
    expect(b.querySelector("[role=img]")!.getAttribute("aria-label")).toBe("finished")
    expect(b.textContent).toContain("9m")
    expect(b.textContent).toContain("$3.40")
    expect(delta("Build").textContent).toContain("+$1.50")
    expect(host.querySelector("[data-run-header=b]")!.textContent).toContain("succeeded")
  })
})
