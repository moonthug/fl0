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
vi.mock("./RunCanvas.tsx", () => ({ RunCanvas: ({ run }: { run: { id: string } }) => <div data-testid="canvas">{run.id}</div> }))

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
    ...[0, 1, 2, 3].flatMap(i => visit("review", 600 + i * 100, 650 + i * 100, 1.475, "Reviewed.\nPages break.\napproved: false")),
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
  await act(async () => root.render(<RunCompare ids={ids} onClose={onClose} />))
}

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

  it("opens a row's output for both Runs, with a line diff", async () => {
    await mount()
    act(() => row("Code review").dispatchEvent(new MouseEvent("click", { bubbles: true })))

    const panel = host.querySelector("[aria-label='Node outputs']")!
    expect(panel.querySelector("[data-output=a] [data-line=removed]")!.textContent).toContain("Looks fine.")
    expect(panel.querySelector("[data-output=b] [data-line=added]")!.textContent).toContain("Pages break.")
    expect(panel.querySelector("[data-output=a] [data-line=same]")!.textContent).toContain("Reviewed.")
  })

  it("says why a Run can't be compared", async () => {
    await mount(["a1b2c3d4", "gone"])

    expect(host.querySelector("[role=alert]")!.textContent).toContain("no such Run")
  })
})
