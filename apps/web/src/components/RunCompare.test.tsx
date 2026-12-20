// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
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
type CanvasProps = { run: { id: string }; viewport?: { x: number; y: number; zoom: number }; onViewportChange?(v: { x: number; y: number; zoom: number }): void }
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

beforeEach(() => {
  details.clear()
  live.clear()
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

async function mount(ids: [string, string] = ["a1b2c3d4", "c3d4e5f6"]) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove() }
  rerender = () => act(async () => root.render(<RunCompare ids={ids} onClose={onClose} />))
  await rerender()
}
let rerender = async () => {}

const row = (label: string) => [...host.querySelectorAll("tbody tr[data-node]")].find(r => r.querySelector("th")?.textContent?.includes(label))!
const delta = (label: string) => row(label).querySelector("[data-delta]")!

describe("RunCompare", () => {
  it("shows both Runs on their canvases, with id, version, status, time and cost", async () => {
    await mount()

    expect([...host.querySelectorAll("[data-testid=canvas]")].map(c => c.textContent)).toEqual(["a1b2c3d4", "c3d4e5f6"])
    const a = host.querySelector("[data-run-header=a]")!.textContent
    expect(a).toContain("a1b2c3d4")
    expect(a).toContain("v17")
    expect(a).toContain("$2.50")
    expect(host.querySelector("[data-run-header=b]")!.textContent).toContain("v18")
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
    expect(badge.querySelector("a")!.getAttribute("href")).toBe("#/flows/ticket")
  })

  it("has no version badge for two Runs of one version", async () => {
    details.set("c3d4e5f6", { ...details.get("c3d4e5f6")!, flowVersion: 17 })
    await mount()

    expect(host.querySelector("[data-versions]")).toBeNull()
  })

  const openReview = async () => {
    await mount()
    act(() => row("Code review").dispatchEvent(new MouseEvent("click", { bubbles: true })))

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

  it("pans and zooms both canvases together", async () => {
    await mount()
    const [a, b] = [...canvases.values()].slice(-2)
    expect(a!.viewport).toEqual(b!.viewport)

    act(() => a!.onViewportChange!({ x: 12, y: -3, zoom: 0.5 }))
    expect(canvases.get(b!.run.id)!.viewport).toEqual({ x: 12, y: -3, zoom: 0.5 })
    act(() => canvases.get(b!.run.id)!.onViewportChange!({ x: 1, y: 2, zoom: 2 }))
    expect(canvases.get(a!.run.id)!.viewport).toEqual({ x: 1, y: 2, zoom: 2 })
  })

  it("keeps both canvases, and where they look, while a Node's outputs are open", async () => {
    await mount()
    const [a] = [...canvases.values()].slice(-2)
    act(() => a!.onViewportChange!({ x: 5, y: 5, zoom: 0.7 }))
    const first = host.querySelector("[data-testid=canvas]")
    act(() => row("Code review").dispatchEvent(new MouseEvent("click", { bubbles: true })))
    act(() => row("Code review").dispatchEvent(new MouseEvent("click", { bubbles: true })))

    expect(host.querySelector("[data-testid=canvas]")).toBe(first)
    expect([...host.querySelectorAll("[data-testid=canvas]")].map(c => c.getAttribute("data-zoom"))).toEqual(["0.7", "0.7"])
  })

  it("opens each Run's last visit, its badge and its words from that same visit", async () => {
    const panel = await openReview()
    const head = (side: string) => panel.querySelector(`[data-output=${side}] [data-visit-head]`)!.textContent

    expect(head("a")).toContain("visit 1 of 1")
    expect(head("b")).toContain("visit 4 of 4")
    expect(head("b")).toContain("out of tries")
    expect(panel.textContent).toContain("output · last visit of each")
    expect(panel.querySelector("[data-output=b]")!.textContent).toContain("Gave up.")
  })

  it("says a visit has no output under Output fields, with why", async () => {
    const panel = await openReview()
    press(panel, "Output fields")

    expect(panel.querySelector("[data-output=b] [data-no-output]")!.textContent).toContain("no output · out of tries")
    expect(panel.querySelector("[data-output=a]")!.textContent).toContain("approved: true")
  })

  it("picks an earlier visit, a Run with fewer visits showing its last", async () => {
    const panel = await openReview()
    expect([...panel.querySelectorAll("[aria-label=Visit] button")].map(b => b.textContent)).toEqual(["1", "2", "3", "4"])
    press(panel, "3")

    expect(panel.querySelector("[data-output=b] [data-visit-head]")!.textContent).toContain("visit 3 of 4")
    expect(panel.querySelector("[data-output=a] [data-visit-head]")!.textContent).toContain("visit 1 of 1")
    expect(panel.querySelector("[data-output=a] [data-line=removed]")!.textContent).toContain("Looks fine.")
    expect(panel.querySelector("[data-output=b] [data-line=added]")!.textContent).toContain("Pages break.")
    expect(panel.querySelector("[data-output=a] [data-line=same]")!.textContent).toContain("Reviewed.")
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
