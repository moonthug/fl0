// @vitest-environment happy-dom
import { ReactFlowProvider } from "@xyflow/react"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Scorecard, ScorecardRow, VersionDetail, VersionSummary } from "../lib/api.ts"
import { bugFix, bugFixNext } from "../lib/versions.fixtures.ts"
import { VersionsView } from "./VersionsView.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const versions = vi.fn<(id: string) => Promise<VersionSummary[]>>()
const version = vi.fn<(id: string, v: number, hash?: string | null) => Promise<VersionDetail>>()
vi.mock("../lib/api.ts", () => ({
  api: { versions: async (id: string) => ({ items: await versions(id) }), version: (id: string, v: number, h?: string | null) => version(id, v, h), scorecard: (id: string, opts: { last: number; merged: boolean }) => scorecard(id, opts), catalog: () => new Promise(() => {}) },
}))

const card = (flowVersion: number, flowHash: string | undefined, statuses: Partial<ScorecardRow["statuses"]>, rest: Partial<ScorecardRow> = {}): ScorecardRow => {
  const all = { succeeded: 0, failed: 0, stuck: 0, stopped: 0, ...statuses }
  return {
    flowVersion, ...(flowHash && { flowHash }), runs: Object.values(all).reduce((a, b) => a + b, 0), statuses: all, endings: [],
    costUsd: { median: 1, p90: 1 }, durationMs: { median: 1000, p90: 1000 }, prs: { runs: 0, merged: 0, closed: 0, open: 0, unknown: 0 }, ...rest,
  }
}
const scorecard = vi.fn<(id: string, opts: { last: number; merged: boolean }) => Promise<Scorecard>>()
const card17 = card(17, "17aaaaaaaaaa", { succeeded: 3, failed: 1 }, { costUsd: { median: 4.1, p90: 5 }, endings: [{ nodeId: "tests", runs: 1, statuses: { failed: 1 } }], prs: { runs: 3, merged: 2, closed: 0, open: 0, unknown: 1 } })

const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString()
const row = (v: number, hash: string, rest: Partial<VersionSummary> = {}): VersionSummary => ({
  version: v, hash, savedAt: at(2), source: "canvas", by: null, note: null, parentId: null, parentVersion: v - 1, parentHash: null, runs: 0, ...rest,
})

const history: VersionSummary[] = [
  row(18, "18aaaaaaaaaa", { note: "Review loop gives up after 3 rounds" }),
  row(17, "17aaaaaaaaaa", { source: "git", note: "Triage asks for repro steps", runs: 9 }),
  row(16, "15aaaaaaaaaa", { note: "layout only", runs: 2 }),
  row(15, "15aaaaaaaaaa", { source: "file", parentVersion: 14, runs: 17 }),
  row(15, "15bbbbbbbbbb", { source: "git", parentVersion: 14, runs: 17 }),
  row(14, "14aaaaaaaaaa", { source: "restore" }),
  row(13, "13aaaaaaaaaa"),
  row(12, "12aaaaaaaaaa"),
]

let host: HTMLDivElement
let unmount = () => {}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] })
  versions.mockResolvedValue(history)
  scorecard.mockImplementation(async (_id, { merged }) => ({ smallSample: 5, rows: merged ? [
    card(15, "15aaaaaaaaaa", { succeeded: 2, stopped: 1 }, { versions: [15, 16], costUsd: { median: 2.5, p90: 3 } }),
    card17,
  ] : [
    card(15, "15aaaaaaaaaa", { succeeded: 2 }),
    card(16, "15aaaaaaaaaa", { stopped: 1 }),
    card17,
  ] }))
  version.mockImplementation(async (_id, v, hash) => ({ ...row(v, hash ?? ""), flow: v === 18 ? bugFixNext() : bugFix() }))
})
afterEach(() => {
  unmount()
  vi.useRealTimers()
})

async function mount() {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<ReactFlowProvider><VersionsView flowId="bug-fix" /></ReactFlowProvider>))
  await act(async () => {})
  unmount = () => { act(() => root.unmount()); host.remove() }
}

const rows = () => [...host.querySelectorAll<HTMLElement>('[aria-label="Versions"] li[data-version]')]
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })) })

describe("VersionsView", () => {
  it("lists the newest five versions with their source, note, parent and Runs, and folds the rest", async () => {
    await mount()

    expect(versions).toHaveBeenCalledWith("bug-fix")
    expect(rows().map(r => r.dataset.version)).toEqual(["v18", "v17", "v16", "v15·15aaaa", "v15·15bbbb", "v14"])
    expect(rows()[0]!.textContent).toContain("Review loop gives up after 3 rounds")
    expect(rows()[0]!.textContent).toContain("from v17")
    expect(rows()[0]!.textContent).toContain("no Runs")
    expect(rows()[1]!.querySelector(".badge")?.textContent).toBe("git")
    expect(rows()[1]!.textContent).toContain("9 Runs")
    expect(rows()[2]!.textContent).toContain("≡ v15")
    expect(rows()[3]!.textContent).toContain("⚠ 2 graphs")
    expect(rows()[5]!.querySelector(".badge")?.textContent).toBe("restore")
    expect(host.querySelector('[aria-label="Versions"]')!.textContent).toContain("2 earlier versions")
  })

  it("compares the newest version with its parent, in the browser, from the two graphs", async () => {
    await mount()

    expect(version).toHaveBeenCalledWith("bug-fix", 18, "18aaaaaaaaaa")
    expect(version).toHaveBeenCalledWith("bug-fix", 17, "17aaaaaaaaaa")
    const sum = host.querySelector('[aria-label="Summary"]')!.textContent
    expect(sum).toContain("+1−1~1")
    expect(sum).toContain("+2−2")
    expect(sum).toMatch(/budgetUsd.*→/)
    expect([...host.querySelectorAll('[aria-label="Change table"] tbody tr')].length).toBeGreaterThan(3)
  })

  it("shows a version that fails to load in the comparison, and keeps the list so another pick still works", async () => {
    version.mockImplementation(async (_id, v, hash) => {
      if (v === 18) throw new Error("version 18: 500")
      return { ...row(v, hash ?? ""), flow: v === 16 ? bugFixNext() : bugFix() }
    })
    await mount()

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("version 18: 500")
    expect(rows()).toHaveLength(6)
    const to = host.querySelector<HTMLSelectElement>('select[aria-label="Compare to"]')!
    await act(async () => {
      to.value = "16:15aaaaaaaaaa"
      to.dispatchEvent(new Event("change", { bubbles: true }))
    })

    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('[aria-label="Summary"]')!.textContent).toContain("+1−1~1")
  })

  it("says a version's graph no longer reads, rather than failing to draw the tab", async () => {
    version.mockImplementation(async (_id, v, hash) => ({ ...row(v, hash ?? ""), flow: v === 18 ? ({ id: "bug-fix", nodes: "not a list" } as unknown as VersionDetail["flow"]) : bugFix() }))
    await mount()

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("v18")
    expect(rows()).toHaveLength(6)
  })

  it("draws the comparison on a canvas", async () => {
    await mount()
    click([...host.querySelectorAll("button")].find(b => b.textContent?.includes("Compare on canvas"))!)

    expect(host.querySelector('.react-flow__node[data-id="lint"] [data-diff="removed"]')).not.toBeNull()
  })
  it("stays on the canvas, side by side, when another pair is picked there", async () => {
    await mount()
    click([...host.querySelectorAll("button")].find(b => b.textContent?.includes("Compare on canvas"))!)
    click(host.querySelector('button[aria-label="Side by side"]')!)
    const waiting: (() => void)[] = []
    version.mockImplementation((_id, v, hash) => new Promise<void>(r => waiting.push(r)).then(() => ({ ...row(v, hash ?? ""), flow: v === 18 ? bugFixNext() : bugFix() })))
    const to = host.querySelector<HTMLSelectElement>('select[aria-label="Compare from"]')!
    await act(async () => {
      to.value = "16:15aaaaaaaaaa"
      to.dispatchEvent(new Event("change", { bubbles: true }))
    })

    expect(host.querySelector('[aria-label="Loading the two versions"]')).not.toBeNull()
    expect(host.querySelector("[data-compare]")?.getAttribute("aria-busy")).toBe("true")
    expect(host.querySelector('button[aria-label="Side by side"]')?.getAttribute("aria-pressed")).toBe("true")
    await act(async () => waiting.forEach(r => r()))
    await act(async () => {})
    expect(host.querySelector('[aria-label="Loading the two versions"]')).toBeNull()
    expect(host.querySelector('button[aria-label="Side by side"]')?.getAttribute("aria-pressed")).toBe("true")
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Compare from"]')!.value).toBe("16:15aaaaaaaaaa")
  })

  it("stays on the canvas, with the picker, when the picked pair fails to load", async () => {
    await mount()
    click([...host.querySelectorAll("button")].find(b => b.textContent?.includes("Compare on canvas"))!)
    version.mockRejectedValue(new Error("gone"))
    const from = host.querySelector<HTMLSelectElement>('select[aria-label="Compare from"]')!
    await act(async () => {
      from.value = "16:15aaaaaaaaaa"
      from.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await act(async () => {})

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("gone")
    // The pair drawn before is hidden, so it isn't read as the one picked.
    expect(host.querySelector("[data-compare]")?.className).toContain("hidden")
    expect(host.querySelector('select[aria-label="Compare from"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label="Side by side"]')).not.toBeNull()
    // The strip went with the pair it described.
    expect(host.querySelector('[aria-label="Outcomes"]')).toBeNull()
  })
})

describe("VersionsView outcomes", () => {
  const strip = () => host.querySelector<HTMLElement>('[aria-label="Outcomes"]')
  const bar = (version: string) => host.querySelector(`li[data-version="${version}"] [data-outcome-bar]`)?.getAttribute("aria-label")

  it("shows each version's last Runs as a bar, with its median cost", async () => {
    await mount()
    const v17 = rows().find(r => r.dataset.version === "v17")!

    expect(bar("v17")).toBe("3 succeeded, 1 failed, 0 stuck, 0 stopped")
    expect(v17.textContent).toContain("$4.10")
    expect(bar("v14")).toBeUndefined()
  })

  it("asks for the last 60 finished Runs, and says so", async () => {
    await mount()

    expect(scorecard).toHaveBeenCalledWith("bug-fix", { last: 60, merged: false })
    expect(host.querySelector('[aria-label="Versions"]')!.textContent).toContain("last 60 finished Runs")
    expect(strip()!.textContent).toContain("last 60 finished Runs")
  })

  it("shows the two compared versions' outcomes, as counts below 5 Runs and percentages from 5", async () => {
    const card18 = card(18, "18aaaaaaaaaa", { succeeded: 5, stuck: 1 }, { endings: [{ nodeId: "review", runs: 1, statuses: { stuck: 1 } }] })
    scorecard.mockResolvedValue({ smallSample: 5, rows: [card17, card18] })
    await mount()
    const lines = [...strip()!.querySelectorAll("[data-outcome]")].map(el => el.textContent)

    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain("v17")
    expect(lines[0]).toContain("3/4")
    expect(lines[0]).not.toContain("%")
    expect(lines[0]).toContain("2/3 merged")
    expect(lines[0]).toContain("1 unread")
    expect(lines[0]).toContain("⛔ tests ×1")
    expect(lines[1]).toContain("v18")
    expect(lines[1]).toContain("83%")
    // A Node in the graph is named as the canvas names it; one that isn't keeps its id.
    expect(lines[1]).toContain("🔁 Review ×1")
    expect(strip()!.querySelector("[title]")?.getAttribute("title")).toContain("Evidence, not proof")
  })

  it("heads the strip's columns and keys its colours on the Versions tab", async () => {
    await mount()
    const heads = [...strip()!.querySelectorAll('[role="columnheader"]')].map(el => el.textContent)

    expect(heads).toEqual(["version", "status", "✓", "median $", "PRs merged", "ended at (not ✓)"])
    expect(strip()!.querySelector("[data-legend]")?.textContent).toBe("succeededfailedstopped")
  })

  it("keeps the strip above the canvas when comparing on it, without the headings", async () => {
    await mount()
    click([...host.querySelectorAll("button")].find(b => b.textContent?.includes("Compare on canvas"))!)

    expect(strip()?.querySelectorAll("[data-outcome]")).toHaveLength(2)
    expect(strip()?.querySelector('[role="columnheader"]')).toBeNull()
  })

  it("asks the server to fold versions with the same graph when ≡ is switched on, and shows its row on each", async () => {
    await mount()
    expect(bar("v16")).toBe("0 succeeded, 0 failed, 0 stuck, 1 stopped")
    const toggle = host.querySelector<HTMLInputElement>('input[aria-label="Merge identical versions"]')!
    click(toggle)
    await act(async () => {})

    expect(scorecard).toHaveBeenLastCalledWith("bug-fix", { last: 60, merged: true })
    expect(bar("v16")).toBe("2 succeeded, 0 failed, 0 stuck, 1 stopped")
    expect(bar("v15·15aaaa")).toBe("2 succeeded, 0 failed, 0 stuck, 1 stopped")
    expect(rows().find(r => r.dataset.version === "v16")!.textContent).toContain("$2.50")
  })

  it("says when the outcomes couldn't be loaded, and doesn't show the unmerged ones as merged", async () => {
    await mount()
    scorecard.mockRejectedValue(new Error("boom"))
    click(host.querySelector<HTMLInputElement>('input[aria-label="Merge identical versions"]')!)
    await act(async () => {})

    expect(bar("v16")).toBeUndefined()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not load how Runs ended: boom")
    expect(rows().length).toBeGreaterThan(0)
  })
})
