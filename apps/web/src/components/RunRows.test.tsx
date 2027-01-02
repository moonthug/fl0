// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AttemptLine, NodeLine } from "../lib/logs.ts"
import { RunRows } from "./RunRows.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const at = (s: number) => new Date(Date.UTC(2026, 11, 19, 8, 0, s)).toISOString()
const attempt = (n: number, startedAt: number, seconds: number | undefined, more: Partial<AttemptLine> = {}): AttemptLine =>
  ({ attempt: n, startedAt: at(startedAt), costUsd: 0, state: seconds === undefined ? "running" : "finished", ...(seconds !== undefined && { durationMs: seconds * 1000, port: "out" }), ...more })
const node = (nodeId: string, type: string, attemptLines: AttemptLine[], loop?: number): NodeLine =>
  ({ nodeId, label: nodeId, type, state: attemptLines.at(-1)!.state, costUsd: 0, attempts: attemptLines.length, attemptLines, ...(loop !== undefined && { loop }) })

const failed = { state: "failed" as const, port: undefined }
const install = node("install", "script", [attempt(1, 0, 30, { ...failed, reason: "registry timed out" }), attempt(2, 40, 50, { waitedMs: 10_000 })])
const build = (...later: AttemptLine[]) => node("build", "agent", [
  attempt(1, 100, 60, { pass: 1, costUsd: 2 }),
  attempt(2, 200, 20, { ...failed, pass: 2, reason: "overloaded", costUsd: 0.5 }), attempt(3, 230, 40, { pass: 2, waitedMs: 10_000, costUsd: 1 }),
  ...later,
], 0)
const review = (...later: AttemptLine[]) => node("review", "subflow", [attempt(1, 160, 30, { pass: 1 }), attempt(2, 270, later.length ? 30 : undefined, { pass: 2 }), ...later], 0)
const twice = [install, build(), review()]
const thrice = [install, build(attempt(4, 310, undefined, { pass: 3 })), review(attempt(3, 400, 5, { pass: 3 }))]

const toggled = vi.fn()
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  toggled.mockClear()
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 19, 8, 5, 0) })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const show = (nodes: NodeLine[], more: Partial<Parameters<typeof RunRows>[0]> = {}) => act(() => root.render(<RunRows runId="r" nodes={nodes} {...more} />))
const find = (selector: string) => host.querySelector<HTMLElement>(selector)
const pass = (n: number) => find(`[data-pass="${n}"]`)!
const button = (el: HTMLElement) => el.querySelector<HTMLButtonElement>("button")!
const line = (el: HTMLElement) => el.querySelector<HTMLElement>("[data-row]")!
const isOpen = (el: HTMLElement) => button(el).getAttribute("aria-expanded") === "true"
const click = (el: HTMLElement) => act(() => el.click())
const cell = (el: HTMLElement, name: string) => line(el).querySelector(`[data-cell="${name}"]`)!.textContent

describe("RunRows", () => {
  it("folds a retried Node into one row with its total, and out to each try with its own times", () => {
    show(twice)
    const row = find('li[data-node="install"]')!
    expect(isOpen(row)).toBe(false)
    expect(cell(row, "took")).toBe("Σ1m 20s")
    expect(row.querySelectorAll("[data-attempt]")).toHaveLength(0)

    click(button(row))
    const tries = [...row.querySelectorAll<HTMLElement>("[data-attempt]")]
    expect(tries.map(t => [t.querySelector("time")!.dateTime, cell(t, "took"), cell(t, "note")])).toEqual([[at(0), "30s", "registry timed out"], [at(40), "50s", "10s"]])
    expect(tries[1]!.textContent).toContain("try 2")
  })

  it("opens from a click anywhere on a row but a link in its Note, and leaves its titles to be hovered", () => {
    show([node("review", "subflow", [attempt(1, 0, undefined)])], { children: () => "the panel", onToggle: toggled, saysOf: () => <a href="#child">Ask is waiting on you</a> })
    const row = find('li[data-node="review"]')!
    const link = row.querySelector("a")!
    expect(link.closest("button")).toBeNull()
    click(link)
    expect(toggled).not.toHaveBeenCalled()

    const name = row.querySelector<HTMLElement>('[title="review"]')!
    expect(name.closest(".pointer-events-none")).toBeNull()
    click(name)
    click(row.querySelector<HTMLElement>('[data-cell="note"]')!)
    click(button(row))
    expect(toggled.mock.calls).toEqual(Array(3).fill([{ nodeId: "review", attempt: 1 }, true]))
  })

  it("asks what to say for each attempt, and for the latest one on the folded row", () => {
    show([node("review", "subflow", [attempt(1, 0, 30, { state: "failed", reason: "exit 1" }), attempt(2, 40, undefined)])], { saysOf: (_, a) => (a.attempt === 2 ? "Build is running" : undefined) })
    const row = find('li[data-node="review"]')!
    expect(cell(row, "note")).toBe("Build is running")
    click(button(row))
    expect(cell(row, "note")).toBe("")
    expect([...row.querySelectorAll<HTMLElement>("[data-attempt]")].map(t => cell(t, "note"))).toEqual(["exit 1", "Build is running"])
  })

  it("boxes a loop's passes, the last open and earlier ones folded", () => {
    show(twice)
    const loop = find("[data-loop]")!
    expect(loop.textContent).toContain("×2")
    expect([1, 2].map(n => isOpen(pass(n)))).toEqual([false, true])
    expect([...pass(2).querySelectorAll("[data-node]")].map(n => n.getAttribute("data-node"))).toEqual(["build", "review"])
    expect(cell(pass(1), "took")).toBe("Σ1m 30s")
    expect(cell(pass(1), "cost")).toBe("$2.00")
  })

  it("counts a running attempt's time so far", () => {
    show(twice)
    expect(cell(pass(2).querySelector<HTMLElement>('[data-node="review"]')!, "took")).toBe("30s")
    act(() => { vi.advanceTimersByTime(2000) })
    expect(cell(pass(2).querySelector<HTMLElement>('[data-node="review"]')!, "took")).toBe("32s")
  })

  it("folds the pass before when a new one starts, but not one opened by hand", () => {
    show(twice)
    show(thrice)
    expect([1, 2, 3].map(n => isOpen(pass(n)))).toEqual([false, false, true])

    click(button(pass(1)))
    show([...thrice])
    expect([1, 2, 3].map(n => isOpen(pass(n)))).toEqual([true, false, true])
  })

  it("folds every pass from the heading, whose arrow follows what shows, then opens them all", () => {
    show(twice)
    const heading = () => button(find("[data-loop]")!)
    expect(heading().getAttribute("aria-expanded")).toBe("true")
    click(heading())
    expect([isOpen(pass(1)), isOpen(pass(2)), heading().getAttribute("aria-expanded")]).toEqual([false, false, "false"])
    click(heading())
    expect([isOpen(pass(1)), isOpen(pass(2))]).toEqual([true, true])
  })

  it("lights one Node in every pass from its total, and dims the rest", () => {
    show(twice)
    const total = find('[data-total="build"]')!
    expect(total.textContent).toContain("2m 0s")
    expect(total.textContent).toContain("$3.50")
    click(total)
    expect([isOpen(pass(1)), isOpen(pass(2))]).toEqual([true, true])
    const dim = (n: number, id: string) => line(pass(n).querySelector<HTMLElement>(`[data-node="${id}"]`)!).className.includes("opacity-30")
    expect([dim(1, "build"), dim(1, "review"), dim(2, "review")]).toEqual([false, true, true])
  })

  it("names the longest Nodes of a big loop and keeps the rest behind a count", () => {
    show(["a", "b", "c", "d", "e", "f"].map((id, i) => node(id, "script", [attempt(1, i, i + 1, { pass: 1 }), attempt(2, 20 + i, i + 1, { pass: 2 })], 0)))
    const totals = () => [...host.querySelectorAll("[data-total]")].map(t => t.getAttribute("data-total"))
    expect(totals()).toEqual(["d", "e", "f"])
    click(find('[aria-label="Show 3 more totals"]')!)
    expect(totals()).toHaveLength(6)
  })

  it("unfolds down to a picked attempt, even in a pass folded by hand", () => {
    show(twice)
    click(button(pass(2)))
    show(twice, { picked: { nodeId: "build", attempt: 2 }, reveal: 1 })
    expect(isOpen(pass(2))).toBe(true)
    expect(find('[data-attempt="2"][data-highlight]')!.textContent).toContain("overloaded")
  })

  it("marks the attempt a person retried the Run for", () => {
    show([node("review", "agent", [attempt(1, 0, 5, { ...failed, reason: "down" }), attempt(2, 60, undefined, { by: "sam" })])], { open: { nodeId: "review" }, children: () => "panel" })
    const last = find('[data-attempt="2"]')!
    expect(last.textContent).toContain("sam")
    expect(last.textContent).toContain("panel")
  })
})
