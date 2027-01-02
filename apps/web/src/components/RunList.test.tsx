// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server"
import { act, useState } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RunSummary } from "../lib/runLog.ts"
import type { RunsFilter } from "../lib/route.ts"
import { RunList } from "./RunList.tsx"

// The list draws spend from the summaries, so a read of a Run's limits would be a request too many.
const limits = vi.hoisted(() => vi.fn())
vi.mock("../lib/api.ts", () => ({ api: { run: () => new Promise(() => {}), stop: vi.fn(), limits }, socketUrl: (id: string) => `ws://test/ws/runs/${id}` }))

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const run = (id: string, status: string, startedAt: string, more: Partial<RunSummary> = {}): RunSummary => ({ id, flowId: "ticket", flowVersion: 3, status, startedAt, ...more })

const flowNames = { ticket: "Ticket to PR", review: "Review" }

const runs = [
  run("done", "succeeded", "2026-12-17T09:00:00Z", { finishedAt: "2026-12-17T09:02:05Z", subject: "FL0-12 Runs page" }),
  run("going", "running", "2026-12-17T09:57:00Z", { spentUsd: 11.2, budgetUsd: 25, flowBudgetUsd: 13 }),
  run("asking", "waiting", "2026-12-17T09:30:00Z", { flowId: "review", flowVersion: 1, subject: "PR #71" }),
  run("broke", "failed", "2026-12-17T08:00:00Z", { finishedAt: "2026-12-17T08:00:40Z", flowId: "unlisted" }),
]

let host: HTMLDivElement
let unmount = () => {}
const onSelect = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-17T10:00:00Z"))
  onSelect.mockReset()
})
afterEach(() => {
  unmount()
  unmount = () => {}
  vi.useRealTimers()
})

let rerender: (list: RunSummary[]) => void
function render(list: RunSummary[], selected?: string, filtered?: RunsFilter) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove() }
  // Keeps the filter as the page's URL does.
  function Page({ list }: { list: RunSummary[] }) {
    const [filter, setFilter] = useState(filtered)

    return <RunList runs={list} flowNames={flowNames} selected={selected} onSelect={onSelect} filter={filter} onFilter={setFilter} />
  }
  rerender = l => act(() => root.render(<Page list={l} />))
  rerender(list)
}

const section = (name: string) => host.querySelector(`section[aria-label="${name}"]`)!
const rows = (name: string) => [...section(name).querySelectorAll("li button[data-run]")]
const lines = (name: string) => rows(name).map(b => [...b.querySelectorAll("span.block")].map(s => s.textContent))
const count = (name: string) => section(name).querySelector(".badge")?.textContent
const click = (el: Element) => act(() => el.dispatchEvent(new MouseEvent("click", { bubbles: true })))

describe("RunList", () => {
  it("has no Logs link beside each Run, since picking a Run opens its Logs", () => {
    render(runs)

    expect(host.querySelector("a[data-logs]")).toBeNull()
  })

  it("lists Runs in progress first, then ended, newest first with a count each", () => {
    render(runs)

    expect(count("In progress")).toBe("2")
    expect(count("Ended")).toBe("2")
    expect(lines("In progress")).toEqual([
      ["Ticket to PR", "v3 · 3m 0s"],
      ["PR #71", "Review · v1 · 30m 0s"],
    ])
    expect(lines("Ended")).toEqual([
      ["FL0-12 Runs page", "Ticket to PR · v3 · 2m 5s"],
      ["unlisted", "v3 · 40s"],
    ])
  })

  it("marks each Run by its status", () => {
    render([...runs, run("lost", "stuck", "2026-12-17T07:00:00Z"), run("halted", "stopped", "2026-12-17T06:00:00Z")])
    const marks = [...host.querySelectorAll("[role=img]")].map(m => [m.getAttribute("aria-label"), m.getAttribute("class")])

    expect(marks.map(m => m[0])).toEqual(["running", "waiting", "succeeded", "failed", "stuck", "stopped"])
    expect(marks[0]![1]).toContain("loading-spinner")
    expect(marks[1]![1]).toContain("text-warning")
    expect(marks[2]![1]).toContain("text-success")
    expect(marks[3]![1]).toContain("text-error")
  })

  it("gives the full subject as a title, for one cut short", () => {
    render(runs)

    expect(host.querySelector('[title="FL0-12 Runs page"]')?.className).toContain("truncate")
  })

  it("marks the selected Run and answers a click with the Run's id", () => {
    render(runs, "asking")
    const current = host.querySelectorAll("[aria-current]")

    expect(current).toHaveLength(1)
    expect(current[0]!.textContent).toContain("PR #71")

    click(rows("Ended")[1]!)
    expect(onSelect).toHaveBeenCalledWith("broke")
  })

  it("has a Stop button on each Run in progress and on none that ended", () => {
    render(runs)

    expect(section("In progress").querySelectorAll('button[aria-label="Stop"]')).toHaveLength(2)
    expect(section("Ended").querySelectorAll('button[aria-label="Stop"]')).toHaveLength(0)
  })

  it("has a Retry button on a Run that failed, and none on one that succeeded or is going", () => {
    render(runs)

    const retries = [...host.querySelectorAll("button")].filter(b => b.textContent === "Retry")
    expect(retries).toHaveLength(1)
    expect(retries[0]!.closest("div")?.querySelector("[data-run]")?.getAttribute("data-run")).toBe("broke")
  })

  it("asks about stopping a Run, naming its Flow, without selecting its row", () => {
    render(runs)
    click(section("In progress").querySelectorAll('button[aria-label="Stop"]')[1]!)

    expect(onSelect).not.toHaveBeenCalled()
    expect(host.querySelector("dialog")!.textContent).toContain("Stop this Run of Review?")
  })

  it("says who stopped a stopped Run", () => {
    render([run("halted", "stopped", "2026-12-17T09:00:00Z", { finishedAt: "2026-12-17T09:01:00Z", reason: "stopped by alice" })])

    expect(lines("Ended")).toEqual([["Ticket to PR", "v3 · 1m 0s · stopped by alice"]])
  })

  it("counts a running Run's duration up each second", () => {
    render(runs)
    act(() => { vi.advanceTimersByTime(2000) })

    expect(lines("In progress")[0]![1]).toBe("v3 · 3m 2s")
  })

  it("says so when no Run is in progress", () => {
    render(runs.filter(r => r.status === "succeeded"))

    expect(section("In progress").textContent).toContain("No Runs in progress")
    expect(count("In progress")).toBe("0")
  })

  it("shows a note alone when there are no Runs at all", () => {
    render([])

    expect(host.textContent).toBe("No Runs yet")
    expect(host.querySelector("select")).toBeNull()
  })

  it("reads the next page from the server once the Runs it holds are all shown", () => {
    const many = Array.from({ length: 30 }, (_, i) => run(`r${i}`, "succeeded", new Date(Date.UTC(2026, 11, 16, 0, i)).toISOString()))
    const onMore = vi.fn()
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    unmount = () => { act(() => root.unmount()); host.remove() }
    act(() => root.render(<RunList runs={many} flowNames={flowNames} onSelect={onSelect} more onMore={onMore} />))
    const more = [...host.querySelectorAll("button")].find(b => b.textContent === "Show more")

    expect(rows("Ended")).toHaveLength(30)
    click(more!)
    expect(onMore).toHaveBeenCalledTimes(1)
  })

  it("shows the newest 50 ended Runs, and 50 more for each Show more", () => {
    const many = Array.from({ length: 120 }, (_, i) => run(`r${i}`, "succeeded", new Date(Date.UTC(2026, 11, 16, 0, i)).toISOString()))
    render(many)
    const more = () => [...host.querySelectorAll("button")].find(b => b.textContent === "Show more")

    expect(rows("Ended")).toHaveLength(50)
    expect(count("Ended")).toBe("120")

    click(more()!)
    expect(rows("Ended")).toHaveLength(100)

    click(more()!)
    expect(rows("Ended")).toHaveLength(120)
    expect(more()).toBeUndefined()
  })

  it("filters by Flow, with All Flows by default", () => {
    render(runs)
    const select = host.querySelector("select")!

    expect([...select.options].map(o => o.textContent)).toEqual(["All Flows", "Review", "Ticket to PR", "unlisted"])
    expect(select.value).toBe("")

    act(() => {
      select.value = "review"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })

    expect(lines("In progress").map(l => l[0])).toEqual(["PR #71"])
    expect(count("Ended")).toBe("0")
  })

  it("lists the Runs behind one ending, until it is cleared", () => {
    const broke = (id: string, ending: string) => run(id, "failed", "2026-12-17T08:00:00Z", { finishedAt: "2026-12-17T08:01:00Z", ending })
    render([...runs, broke("spent", "budget spent"), broke("built", "build failed")], undefined, { flow: "ticket", ending: "budget spent" })
    expect(rows("Ended").map(r => r.getAttribute("data-run"))).toEqual(["spent"])

    click([...host.querySelectorAll("button")].find(b => b.textContent === "budget spent")!)
    expect(rows("Ended").map(r => r.getAttribute("data-run"))).toEqual(["done", "spent", "built"])
    expect(host.querySelector("select")!.value).toBe("ticket")
  })

  it("keeps an ending's Runs to its period, in whole UTC days", () => {
    const spent = (id: string, startedAt: string) => run(id, "failed", startedAt, { finishedAt: startedAt, ending: "budget spent" })
    render([spent("in", "2026-12-11T00:00:00Z"), spent("before", "2026-12-10T23:59:00Z")], undefined, { flow: "ticket", ending: "budget spent", days: "7" })

    expect(rows("Ended").map(r => r.getAttribute("data-run"))).toEqual(["in"])
  })

  it("keeps a Flow picked that has no Runs read", () => {
    render(runs, undefined, { flow: "quiet" })

    expect(host.querySelector("select")!.value).toBe("quiet")
    expect(count("Ended")).toBe("0")
  })

  it("offers no choice of Flow when every Run is of one", () => {
    render(runs.filter(r => r.flowId === "ticket"))

    expect(host.querySelector('select[aria-label="Flow"]')).toBeNull()
  })

  it("finds Runs by words from their subject or Flow, once typing pauses", () => {
    render(runs)
    const box = host.querySelector<HTMLInputElement>('input[aria-label="Find a Run"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "ticket fl0-12")
      box.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(rows("Ended")).toHaveLength(2)

    act(() => { vi.advanceTimersByTime(300) })
    expect(rows("Ended").map(r => r.getAttribute("data-run"))).toEqual(["done"])
    expect(section("In progress")).toBeNull()
  })

  it("marks a Run waiting for a usage limit with a clock and its time, not as someone's turn", () => {
    render([run("limited", "waiting", "2026-12-17T09:30:00Z", { pausedUntil: new Date(2026, 11, 17, 14, 30).toISOString() })])
    const mark = host.querySelector('[aria-label="waiting"]')!

    expect(mark.getAttribute("class")).not.toContain("text-warning")
    expect(host.textContent).toMatch(/usage limit, until .*14:30/)
  })

  it("shows the Runs of any status picked, waiting ones as in progress, and all again with none picked", () => {
    render(runs)
    const toggle = (name: string) => click(host.querySelector(`[aria-label="Status"] [aria-label="${name}"]`)!)
    const shown = () => [...host.querySelectorAll("[data-run]")].map(r => r.getAttribute("data-run"))

    toggle("Failed")
    expect(shown()).toEqual(["broke"])
    toggle("In progress")
    expect(shown()).toEqual(["going", "asking", "broke"])
    toggle("Failed")
    toggle("In progress")
    expect(shown()).toHaveLength(4)
  })

  it("shows that more matching Runs are on their way, rather than calling the list complete", () => {
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    unmount = () => { act(() => root.unmount()); host.remove() }
    act(() => root.render(<RunList runs={runs} flowNames={flowNames} onSelect={onSelect} filter={{ find: "nothing like it" }} loadingMore />))

    expect(section("Ended").querySelector('[aria-label="Reading more Runs"]')).not.toBeNull()
    expect(host.textContent).not.toContain("No Runs match")
  })

  it("says so when no Run matches", () => {
    render(runs, undefined, { find: "nothing like it" })

    expect(host.textContent).toContain("No Runs match")
  })

  it("names a scheduled Run by its Flow, with the schedule in words", () => {
    render([run("tick", "succeeded", "2026-12-17T09:00:00Z", { finishedAt: "2026-12-17T09:00:01Z", subject: "cron */15 * * * *" })])

    expect(lines("Ended")).toEqual([["Ticket to PR", "every 15 min · v3 · 1s"]])
  })

  it("says when a Run started and last did anything, how often it was retried and why it failed", () => {
    // Local times, so the test reads the same in any time zone.
    const at = (day: number, h: number, m: number) => new Date(2026, 11, day, h, m).toISOString()
    vi.setSystemTime(new Date(2026, 11, 17, 20))
    render([run("again", "failed", at(16, 9, 5), { finishedAt: at(17, 11, 30), lastEventAt: at(17, 11, 31), retries: 2, ending: "build failed" })])
    const row = host.querySelector('[data-run="again"]')!

    expect(row.querySelector("[data-times]")!.textContent).toBe("Started 16 Dec 09:05Last event 11:31")
    expect(row.querySelector("[data-retries]")!.textContent).toBe("2")
    expect(row.querySelector("[data-ending]")!.textContent).toBe("build failed")
  })

  it("shows what an ended Run spent, with no meter", () => {
    render([run("paid", "succeeded", "2026-12-17T09:00:00Z", { finishedAt: "2026-12-17T09:01:00Z", spentUsd: 1.21, budgetUsd: 10 })])

    expect(host.querySelector('[data-run="paid"]')!.textContent).toContain("$1.21")
    expect(host.querySelector('[role="meter"]')).toBeNull()
  })

  it("shows each Run's spend against the limit in force from its summary, with a thin meter, and reads nothing more", () => {
    render(runs)

    const going = host.querySelector('[data-run="going"]')!
    expect(going.textContent).toContain("$11.20 / $25")
    expect(going.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe("11.2")
    expect(going.querySelector('[aria-label="the Flow\'s own $13"]')).not.toBeNull()
    expect(host.querySelector('[data-run="done"] [role="meter"]')).toBeNull()
    expect(limits).not.toHaveBeenCalled()
  })

  it("shows a going Run's new spend when a poll brings it", () => {
    render(runs)
    rerender(runs.map(r => (r.id === "going" ? { ...r, spentUsd: 14.5 } : r)))

    expect(host.querySelector('[data-run="going"]')!.textContent).toContain("$14.50 / $25")
  })
})

describe("RunList ticking", () => {
  it("ticks a Run from its checkbox without selecting it, and labels the two ticked A and B", () => {
    const onTick = vi.fn()
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    unmount = () => { act(() => root.unmount()); host.remove() }
    act(() => root.render(<RunList runs={runs} flowNames={flowNames} onSelect={onSelect} ticked={["broke", "done"]} onTick={onTick} />))

    const box = (id: string) => host.querySelector<HTMLInputElement>(`input[type=checkbox][data-tick="${id}"]`)!
    expect(box("done").checked).toBe(true)
    expect(box("going").checked).toBe(false)
    expect(host.querySelector(`[data-tick-label="broke"]`)?.textContent).toBe("A")
    expect(host.querySelector(`[data-tick-label="done"]`)?.textContent).toBe("B")

    click(box("going"))
    expect(onTick).toHaveBeenCalledWith("going")
    expect(onSelect).not.toHaveBeenCalled()
  })

  it("shows no checkboxes when ticking isn't offered", () => {
    render(runs)

    expect(host.querySelector("input[type=checkbox]")).toBeNull()
  })
})

describe("RunList families", () => {
  const child = (id: string, parent: string, status: string, startedAt: string, more: Partial<RunSummary> = {}) =>
    run(id, status, startedAt, { flowId: "review", flowVersion: 1, parent: { runId: parent, nodeId: "n" }, ...more })
  const family = [
    run("p", "running", "2026-12-17T09:40:00Z", { subject: "FL0-251 The header" }),
    child("c1", "p", "succeeded", "2026-12-17T09:41:00Z", { finishedAt: "2026-12-17T09:47:10Z", outcome: "PR #199", spentUsd: 3.1, budgetUsd: 50 }),
    child("c2", "p", "failed", "2026-12-17T09:48:00Z", { finishedAt: "2026-12-17T09:50:00Z", outcome: "changes asked for" }),
    child("c3", "p", "running", "2026-12-17T09:55:00Z", { parent: { runId: "p", nodeId: "n", visit: 1 } }),
    run("old", "succeeded", "2026-12-17T08:00:00Z", { finishedAt: "2026-12-17T08:10:00Z", subject: "FL0-249 Panels" }),
    child("o1", "old", "succeeded", "2026-12-17T08:01:00Z", { finishedAt: "2026-12-17T08:05:00Z" }),
  ]
  const childRows = () => [...host.querySelectorAll("button[data-run][data-depth]")].map(b => b.getAttribute("data-run"))

  const blocks = () => [...host.querySelectorAll("[data-block]")].map(b => [b.getAttribute("data-block"), b.getAttribute("data-tone")])

  it("lists a family as one Run, with a line per subflow and a block for each of its rounds", () => {
    render(family)

    expect(count("In progress")).toBe("1")
    expect(count("Ended")).toBe("1")
    expect(rows("In progress").map(b => b.getAttribute("data-run"))).toEqual(["p"])
    expect(host.querySelectorAll("[data-subflow]")).toHaveLength(2)
    expect(host.querySelector("[data-subflow]")?.textContent).toContain("Review")
    expect(blocks()).toEqual([["c1", "good"], ["c2", "bad"], ["c3", "going"], ["o1", "good"]])
  })

  it("lists no rounds of their own, as each has its block", () => {
    render(family)

    expect(childRows()).toEqual([])
  })

  it("sets out a Run with subflows as it does any other", () => {
    render([{ ...family[4]!, id: "with" }, child("k", "with", "succeeded", "2026-12-17T08:01:00Z"), { ...family[4]!, id: "without" }])
    const html = (id: string) => host.querySelector(`button[data-run="${id}"]`)!.parentElement!.outerHTML.replace(id, "")

    expect(html("with")).toBe(html("without"))
  })

  it("opens a round from its block", () => {
    render(family)

    click(host.querySelector('[data-block="c2"]')!)
    expect(onSelect).toHaveBeenCalledWith("c2")
  })

  it("counts the earlier rounds when there are more than fit", () => {
    render([family[0]!, ...Array.from({ length: 10 }, (_, i) => child(`r${i}`, "p", "succeeded", `2026-12-17T09:4${i}:00Z`))])

    expect(blocks().map(b => b[0])).toEqual(["r3", "r4", "r5", "r6", "r7", "r8", "r9"])
    expect(host.querySelector("[data-subflow]")?.textContent).toContain("+3")
  })

  it("lists a child whose parent isn't loaded on its own, with a link to the parent", () => {
    render([child("lost", "gone-parent", "running", "2026-12-17T09:55:00Z")])

    expect(count("In progress")).toBe("1")
    click(host.querySelector('button[data-parent-link="lost"]')!)
    expect(onSelect).toHaveBeenCalledWith("gone-parent")
  })

  it("lists the rounds to tick while comparing, with Stop and Retry", () => {
    const onTick = vi.fn()
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    unmount = () => { act(() => root.unmount()); host.remove() }
    act(() => root.render(<RunList runs={family} flowNames={flowNames} onSelect={onSelect} ticked={[]} onTick={onTick} />))
    const rowOf = (id: string) => host.querySelector(`button[data-run="${id}"]`)!.parentElement!

    expect(childRows()).toEqual(["c1", "c2", "c3", "o1"])
    expect(rowOf("c3").querySelector('button[aria-label="Stop"]')).not.toBeNull()
    expect([...rowOf("c2").querySelectorAll("button")].some(b => b.textContent === "Retry")).toBe(true)
    act(() => rowOf("c1").querySelector<HTMLInputElement>("input[type=checkbox]")!.click())
    expect(onTick).toHaveBeenCalledWith("c1")
  })
})

describe("RunList Needs you", () => {
  it("pins Needs you above In progress, and leaves it out when nothing needs you", () => {
    const item = { runId: "f1", flowId: "ticket", subject: "FL0-9 Broke", kind: "failed" as const, at: new Date().toISOString(), cause: "other" as const, causeText: "build: it broke" }
    const html = renderToStaticMarkup(<RunList runs={runs} flowNames={flowNames} onSelect={onSelect} needsYou={[item]} />)
    expect(html.indexOf("Needs you")).toBeGreaterThan(-1)
    expect(html.indexOf(`<section aria-label="Needs you"`)).toBeLessThan(html.indexOf(`<section aria-label="In progress"`))
    expect(renderToStaticMarkup(<RunList runs={runs} flowNames={flowNames} onSelect={onSelect} />)).not.toContain("Needs you")
  })
})
