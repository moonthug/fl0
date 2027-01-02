// @vitest-environment happy-dom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import type { Step } from "../../lib/childRuns.ts"
import type { ChildRunView } from "../../lib/useChildRun.ts"
import { SubflowProcess } from "./SubflowProcess.tsx"

const views = vi.hoisted(() => ({} as Record<string, ChildRunView & { inner?: string }>))
const followed = vi.hoisted(() => [] as { id: string; ended: boolean }[])
vi.mock("../../lib/useChildRun.ts", () => ({
  useChildRun: (id: string, _on: boolean, ended = false) => { followed.push({ id, ended }); return views[id] },
  innerChild: (v: { inner?: string }) => v.inner,
}))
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

const step = (nodeId: string, state: Step["state"], extra: Partial<Step> = {}): Step => ({ nodeId, label: nodeId, type: "script", state, visits: 1, lines: [], recent: [], startedAt: "2027-01-01T10:00:00Z", ...extra })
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
  click(button(/item 3/))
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
  views.c9 = { ...view(steps), events: [ev(0, "node.started", "build"), line(1, "c9/build says hi")] }
  const { rerender } = render(<SubflowProcess entries={[child(0, "c9", "running")]} />)
  await act(async () => {})
  expect(reads.calls).toEqual(["c9/build"])

  views.c9 = { ...view(steps), events: [ev(0, "node.started", "build"), line(1, "c9/build says hi"), line(2, "compiling"), line(3, "linking")] }
  rerender(<SubflowProcess entries={[child(0, "c9", "running")]} />)
  await act(async () => {})
  expect(reads.calls).toEqual(["c9/build"])
  expect(box.textContent).toContain("compiling")
  expect(box.textContent).toContain("linking")

  views.c9 = { ...view([step("build", "finished")]), events: [ev(0, "node.started", "build"), line(1, "c9/build says hi"), line(2, "compiling"), line(3, "linking"), ev(4, "node.finished", "build")] }
  rerender(<SubflowProcess entries={[child(0, "c9", "running")]} />)
  await act(async () => {})
  expect(reads.calls).toEqual(["c9/build", "c9/build"])
})

it("keeps the lines that came live when a step ends and its last read fails, until a read holds them", async () => {
  const live = [ev(0, "node.started", "build"), line(1, "c6/build says hi"), line(2, "error: no such file")]
  views.c6 = { ...view([step("build", "running")]), events: live }
  const { rerender } = render(<SubflowProcess entries={[child(0, "c6", "running")]} />)
  await act(async () => {})
  expect(box.textContent).toContain("no such file")

  reads.fail = true
  views.c6 = { ...view([step("build", "failed", { reason: "exit 1" })], "failed"), events: [...live, ev(3, "node.failed", "build", { reason: "exit 1" })] }
  rerender(<SubflowProcess entries={[child(0, "c6", "failed")]} />)
  await act(async () => {})
  reads.fail = false
  expect(box.querySelector("[role=alert]")?.textContent).toContain("500")
  expect(box.textContent).toContain("no such file")
  expect(box.textContent!.split("c6/build says hi")).toHaveLength(2)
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

const started = (trigger: unknown, at = "2027-01-01T10:00:00Z") => ({ runId: "x", seq: 0, at, kind: "run.started", trigger }) as ChildRunView["events"][number]
// Each line's words, one leaf element at a time, as they read across.
const lines = () => [...box.querySelectorAll("[aria-label='Child Runs'] li")].map(li => [...li.querySelectorAll("span")].filter(s => !s.querySelector("span")).map(s => s.textContent?.trim()).filter(Boolean).join(" "))

it("gives each item a line, queued ones too: its name, a part per step, what it is doing or how it went, and its time", async () => {
  vi.useFakeTimers({ now: Date.parse("2027-01-01T10:10:00Z"), toFake: ["Date"] })
  views.core = { ...view([step("lint", "finished"), step("test", "finished")], "succeeded"), events: [started("packages/core"), { runId: "x", seq: 9, at: "2027-01-01T10:04:10Z", kind: "run.finished", status: "succeeded" }] }
  views.web = { ...view([step("prep", "finished"), step("build", "running", { lines: ["Edit src/app.tsx"], lastLineAt: "2027-01-01T10:09:58Z" }), step("test", "next")]), events: [started({ name: "packages/web" }, "2027-01-01T10:01:00Z")] }
  render(<SubflowProcess concurrency={2} entries={[child(0, "core", "succeeded", 3), child(1, "web", "running", 3)]} />)
  await act(async () => {})
  expect(lines()).toEqual([
    "packages/core passed 4m 10s",
    "packages/web build Edit src/app.tsx 2s 9m 0s",
    "item 3 queued: 2 run at a time",
  ])
  const bar = box.querySelectorAll("[aria-label='Child Runs'] li")[1]!.querySelectorAll("[data-part]")
  expect([...bar].map(p => p.getAttribute("data-part"))).toEqual(["finished", "running", "next"])
  expect(box.querySelector("[aria-label='Child Runs'] li:nth-child(3) button")?.hasAttribute("disabled")).toBe(true)
  vi.useRealTimers()
})

it("opens a running Subflow step out to the inner child's running step, and shows that step's log, at any depth", async () => {
  views.outer = { ...view([step("prep", "finished"), step("fix", "running", { type: "subflow", label: "Fix lint" })]), inner: "mid" }
  views.mid = { ...view([step("lintflow", "running", { type: "subflow", label: "Lint" })]), inner: "deep" }
  views.deep = view([step("build", "running", { label: "Build" })])
  render(<SubflowProcess entries={[child(0, "outer", "running")]} />)
  await act(async () => {})
  const strip = box.querySelector("[aria-label=Steps]")!.textContent!.replace(/\s+/g, " ")
  expect(strip).toMatch(/Fix lint.*›.*Lint.*›.*Build/)
  expect(pressed()).toEqual(["Build"])
  expect(box.textContent).toContain("deep/build says hi")
})

it("keeps a socket line logged in the same millisecond as the last line read, and never repeats one", async () => {
  const same = "2027-01-01T10:00:01Z"
  const log = (seq: number, text: string) => ({ runId: "c7", seq, at: same, kind: "node.log", nodeId: "build", entry: { kind: "output", stream: "stdout", text } }) as ChildRunView["events"][number]
  views.c7 = { ...view([step("build", "running")]), events: [ev(0, "node.started", "build"), log(1, "c7/build says hi"), log(2, "second in the same ms")] }
  render(<SubflowProcess entries={[child(0, "c7", "running")]} />)
  await act(async () => {})
  expect(box.textContent).toContain("second in the same ms")
  expect(box.textContent!.split("c7/build says hi")).toHaveLength(2)
})

it("reads a finished Subflow's whole log before listing its children, so none past the first page shows as running", async () => {
  const items = Array.from({ length: 30 }, (_, i) => i)
  for (const i of items) views[`k${i}`] = view([step("lint", "finished")], "succeeded")
  const full = [...items.map(i => child(i, `k${i}`, "running", 30)), ...items.map(i => child(i, `k${i}`, "succeeded", 30))]
  const firstPage = full.slice(0, 50)
  let asked = 0
  const readAll = async () => { asked++; return full }
  followed.length = 0

  const { rerender } = render(<SubflowProcess entries={firstPage} hasMore readAll={readAll} />)
  await act(async () => {})
  expect(asked).toBe(1)
  expect(followed).toEqual([])
  expect(box.textContent).toContain("Reading")

  rerender(<SubflowProcess entries={full} hasMore={false} readAll={readAll} />)
  const lines = [...box.querySelectorAll("[aria-label='Child Runs'] li")]
  expect(lines).toHaveLength(30)
  expect(lines.every(l => l.textContent?.includes("passed"))).toBe(true)
  expect(followed.every(f => f.ended)).toBe(true)
  expect(asked).toBe(1)
})

it("says when a Subflow's whole log can't be read, and reads it again on retry", async () => {
  let fails = 1
  let asked = 0
  const readAll = async () => { asked++; if (fails-- > 0) throw new Error("500"); return [] }
  render(<SubflowProcess entries={[child(0, "k0", "running", 30)]} hasMore readAll={readAll} />)
  await act(async () => {})
  expect(box.textContent).toContain("500")
  click(button("retry"))
  await act(async () => {})
  expect(asked).toBe(2)
})

it("gives a waiting child's line a link to its question beside the button that picks it, so a child not picked can be answered", async () => {
  views.calm = view([step("build", "running")])
  views.asks = view([step("prep", "finished"), step("ask", "waiting", { type: "human", label: "Ask" })], "waiting")
  render(<SubflowProcess entries={[child(0, "calm", "running", 2), child(1, "asks", "running", 2)]} />)
  await act(async () => {})
  const line = box.querySelectorAll("[aria-label='Child Runs'] li")[1]!
  const question = [...line.querySelectorAll("a")].find(a => a.textContent === "Ask is waiting on you")!
  expect(question.getAttribute("href")).toMatch(/asks.*node=ask/)
  expect(question.closest("button")).toBeNull()
  expect(pressed()).toEqual(["build"])
})

it("links the panel to the question of the deepest Run it follows when a Subflow inside the child waits", async () => {
  views.top = { ...view([step("fix", "running", { type: "subflow", label: "Fix lint" })]), inner: "low" }
  views.low = view([step("ask", "waiting", { type: "human", label: "Ask" })], "waiting")
  render(<SubflowProcess entries={[child(0, "top", "running")]} />)
  await act(async () => {})
  const question = [...box.querySelectorAll("a")].find(a => a.textContent?.endsWith("is waiting on you"))
  expect(question?.textContent).toBe("Fix lint › Ask is waiting on you")
  expect(question?.getAttribute("href")).toMatch(/low.*node=ask/)
})
