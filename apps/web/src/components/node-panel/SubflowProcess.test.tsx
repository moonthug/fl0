// @vitest-environment happy-dom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import type { Step } from "../../lib/childRuns.ts"
import type { ChildRunView } from "../../lib/useChildRun.ts"
import { SubflowProcess } from "./SubflowProcess.tsx"

const views = vi.hoisted(() => ({} as Record<string, ChildRunView>))
vi.mock("../../lib/useChildRun.ts", () => ({ useChildRun: (id: string) => views[id] }))
const reads = vi.hoisted(() => ({ calls: [] as string[], fail: false }))
vi.mock("../../lib/attempts.ts", async orig => ({
  ...(await orig<typeof import("../../lib/attempts.ts")>()),
  fetchAttempts: async (runId: string, nodeId: string) => {
    reads.calls.push(`${runId}/${nodeId}`)
    if (reads.fail) throw new Error("500")
    return [{ attempt: 1, startedAt: "2027-01-01T10:00:00Z", log: { entries: [{ at: "2027-01-01T10:00:01Z", kind: "output", stream: "stdout", text: `${runId}/${nodeId} says hi` }] }, outcome: { kind: "running" } }]
  },
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
let box: HTMLElement
afterEach(() => { act(() => root?.unmount()); root = undefined; box?.remove() })
function render(ui: ReactNode) {
  box = document.body.appendChild(document.createElement("div"))
  root = createRoot(box)
  act(() => root!.render(ui))
  return { rerender: (next: ReactNode) => act(() => root!.render(next)) }
}
const buttons = () => [...box.querySelectorAll("button")]
const button = (name: RegExp | string) => buttons().find(b => (typeof name === "string" ? (b.getAttribute("aria-label") ?? b.textContent) === name : name.test(b.getAttribute("aria-label") ?? b.textContent ?? "")))!
const click = (b: HTMLElement) => act(() => b.click())
const link = () => [...box.querySelectorAll("a")].find(a => a.textContent === "Open its Run ↗")!.getAttribute("href")

const step = (nodeId: string, state: Step["state"], extra: Partial<Step> = {}): Step => ({ nodeId, label: nodeId, type: "script", state, visits: 1, lines: [], startedAt: "2027-01-01T10:00:00Z", ...extra })
const view = (steps: Step[], status = "running"): ChildRunView => ({ events: [], status, steps, replayed: true })
const child = (index: number, runId: string, status: string, total = 1) => ({ at: "2027-01-01T10:00:00Z", kind: "child" as const, index, total, runId, status: status as "running" })
const pressed = () => [...box.querySelectorAll("[aria-label=Steps] button")].filter(b => b.getAttribute("aria-pressed") === "true").map(b => b.getAttribute("aria-label")?.split(",")[0])

it("opens on the running step, follows it to the next, and holds a step picked by hand until the running one is picked again", async () => {
  views.c1 = view([step("prepare", "finished", { durationMs: 6000 }), step("build", "running"), step("test", "next")])
  const { rerender } = render(<SubflowProcess entries={[child(0, "c1", "running")]} />)
  expect(pressed()).toEqual(["build"])
  await act(async () => {})
  expect(box.textContent).toContain("c1/build says hi")
  expect(link()).toContain("c1")

  views.c1 = view([step("prepare", "finished"), step("build", "finished"), step("test", "running")])
  rerender(<SubflowProcess entries={[child(0, "c1", "running")]} />)
  expect(pressed()).toEqual(["test"])

  // Steps are buttons, so the keyboard reaches them.
  const prepare = button(/^prepare, finished/)
  expect(prepare.tabIndex).toBe(0)
  click(prepare)
  expect(pressed()).toEqual(["prepare"])
  views.c1 = view([step("prepare", "finished"), step("build", "finished"), step("test", "finished"), step("push", "running")])
  rerender(<SubflowProcess entries={[child(0, "c1", "running")]} />)
  expect(pressed()).toEqual(["prepare"])

  click(button(/^push, running/))
  views.c1 = view([step("prepare", "finished"), step("push", "finished"), step("tag", "running")])
  rerender(<SubflowProcess entries={[child(0, "c1", "running")]} />)
  expect(pressed()).toEqual(["tag"])
})

it("with several children opens on the first running one, and Open its Run goes to the one picked", async () => {
  views.a = view([step("lint", "finished")], "succeeded")
  views.b = view([step("build", "running")])
  views.c = view([step("fix", "running")])
  render(<SubflowProcess entries={[child(0, "a", "succeeded", 5), child(1, "b", "running", 5), child(2, "c", "running", 5)]} />)
  expect(link()).toContain("/b")
  click(button(/item 3 of 5/))
  expect(link()).toContain("/c")
  await act(async () => {})
})

it("opens a failed child on the step that failed, and shows a looped step once with its visits", async () => {
  views.f = view([step("fix", "finished", { visits: 2, durationMs: 1000 }), step("test", "failed", { durationMs: 2000 })], "failed")
  render(<SubflowProcess entries={[child(0, "f", "failed")]} />)
  expect(pressed()).toEqual(["test"])
  expect(button("fix, finished, 1.0s, ran 2 times")).toBeTruthy()
  await act(async () => {})
})

const ev = (seq: number, kind: string, nodeId: string, extra: Record<string, unknown> = {}) => ({ runId: "c9", seq, at: `2027-01-01T10:00:0${seq}Z`, kind, nodeId, ...extra }) as ChildRunView["events"][number]
const line = (seq: number, text: string) => ev(seq, "node.log", "build", { entry: { kind: "output", stream: "stdout", text } })

it("shows a running step's new lines from the socket without reading its attempts again, and reads them again when an attempt ends", async () => {
  reads.calls = []
  const steps = [step("build", "running")]
  views.c9 = { ...view(steps), events: [ev(0, "node.started", "build")] }
  const { rerender } = render(<SubflowProcess entries={[child(0, "c9", "running")]} />)
  await act(async () => {})
  expect(reads.calls).toEqual(["c9/build"])

  views.c9 = { ...view(steps), events: [ev(0, "node.started", "build"), line(2, "compiling"), line(3, "linking")] }
  rerender(<SubflowProcess entries={[child(0, "c9", "running")]} />)
  await act(async () => {})
  expect(reads.calls).toEqual(["c9/build"])
  expect(box.textContent).toContain("compiling")
  expect(box.textContent).toContain("linking")

  views.c9 = { ...view([step("build", "finished")]), events: [ev(0, "node.started", "build"), line(2, "compiling"), line(3, "linking"), ev(4, "node.finished", "build")] }
  rerender(<SubflowProcess entries={[child(0, "c9", "running")]} />)
  await act(async () => {})
  expect(reads.calls).toEqual(["c9/build", "c9/build"])
})

it("says when a step's attempts can't be read, and reads them again on retry", async () => {
  reads.calls = []
  reads.fail = true
  views.c8 = view([step("build", "running")])
  render(<SubflowProcess entries={[child(0, "c8", "running")]} />)
  await act(async () => {})
  expect(box.querySelector("[role=alert]")?.textContent).toContain("500")
  reads.fail = false
  click(button("retry"))
  await act(async () => {})
  expect(reads.calls).toHaveLength(2)
  expect(box.textContent).toContain("c8/build says hi")
})
