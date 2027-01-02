// @vitest-environment happy-dom
import { act, useState } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AgentSlotsInUse, FlowEntry, FlowStats, FlowSummary, SwitchResult } from "../lib/api.ts"
import type { FlowsView, Period } from "../lib/route.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { FlowsPage } from "./FlowsPage.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const flowStats = vi.fn<(days: Period) => Promise<FlowStats[]>>()
const listed = vi.fn<() => Promise<FlowSummary[]>>()
const setEnabled = vi.fn<(id: string, enabled: boolean) => Promise<SwitchResult>>()
const readFlow = vi.fn<(id: string) => Promise<FlowEntry>>()
const agentSlots = vi.fn<() => Promise<AgentSlotsInUse>>()
vi.mock("../lib/api.ts", () => ({
  api: { flowStats: (d: Period) => flowStats(d), flows: () => listed(), setEnabled: (id: string, on: boolean) => setEnabled(id, on), flow: (id: string) => readFlow(id), catalog: async () => ({}), agentSlots: () => agentSlots() },
}))
let runs: RunSummary[] = []
vi.mock("../lib/useRuns.ts", () => ({ useRuns: () => ({ runs, loading: false }) }))

const NONE = { succeeded: 0, failed: 0, stuck: 0, stopped: 0, running: 0, waiting: 0 }
const ticket: FlowStats = {
  id: "ticket-to-pr", name: "Ticket to PR", version: 9, enabled: true, trigger: { kind: "adapter", detail: "adapter tracker issue.queue" },
  runs: 21, byStatus: { ...NONE, succeeded: 8, failed: 9, stopped: 3, running: 1 },
  timeSec: { median: 942, p90: 2904 }, costUsd: { total: 210, avg: 10, perSuccess: 26.25, wasted: 126 },
  perDay: [0, 0, 0, 5, 6, 0, 10], lastRunAt: "2026-12-21T09:00:00Z",
  daily: [0, 0, 0, 5, 6, 0, 10].map((runs, i) => ({ day: `2026-12-${15 + i}`, runs, avgCostUsd: runs ? 10 : null, successRate: runs ? 0.4 : null, tokensIn: null, tokensOut: null, cacheRate: null })),
  weekOnWeek: { last: { runs: 21, successRate: 0.4, costPerRunUsd: 10, medianSec: 942 }, prior: { runs: 0, successRate: null, costPerRunUsd: null, medianSec: null } },
  versions: [
    { version: 9, runs: 10, successRate: 0.6, medianSec: 600, avgCostUsd: 12, liveAt: "2026-12-19T10:00:00Z" },
    { version: 8, runs: 2, successRate: 0.5, medianSec: 60, avgCostUsd: 1, liveAt: "2026-12-18T10:00:00Z" },
    { version: 7, runs: 9, successRate: 0.3, medianSec: 1200, avgCostUsd: 4, liveAt: "2026-11-01T10:00:00Z" },
  ],
  nodes: [{ id: "build", type: "agent", costUsd: 200, timeSec: 1, failures: 0 }, { id: "tests", type: "gate", costUsd: 0, timeSec: 1, failures: 2 }],
  endings: [{ reason: "budget spent", runs: 8 }, { reason: "build failed", runs: 4 }], reworkRuns: 7,
}
const research: FlowStats = {
  ...ticket, id: "research", name: "Research", version: 2, enabled: false, trigger: { kind: "cron", detail: "cron 0 12 * * *" },
  runs: 40, byStatus: { ...NONE, succeeded: 40 }, timeSec: { median: 12, p90: 20 }, costUsd: { total: 4, avg: 0.1, perSuccess: 0.1, wasted: 0 }, versions: [], nodes: [], endings: [], reworkRuns: 0,
}
const selfCheck: FlowStats = {
  ...research, id: "self-check", name: "Self check", enabled: true, trigger: { kind: "manual", detail: "manual" }, runs: 0, byStatus: NONE,
  timeSec: { median: null, p90: null }, costUsd: { total: 0, avg: 0, perSuccess: null, wasted: 0 }, perDay: [], lastRunAt: null,
}

let host: HTMLDivElement
let unmount = () => {}
let view: FlowsView
let again: () => Promise<void>

beforeEach(() => {
  runs = []
  flowStats.mockReset().mockResolvedValue([selfCheck, research, ticket])
  listed.mockReset().mockResolvedValue([])
  setEnabled.mockReset().mockImplementation(async (_, enabled) => ({ ok: true, enabled }))
  agentSlots.mockReset().mockResolvedValue({ inUse: 0, byProvider: {}, holders: [], queued: [] })
  readFlow.mockReset().mockImplementation(async id => ({ id, ok: true, flow: { id, name: id, version: 9, policy: { budgetUsd: 50 }, nodes: [{ id: "go", type: "trigger", source: "manual" }], edges: [] } } as unknown as FlowEntry))
})
afterEach(() => unmount())

async function mount(start: FlowsView = { flow: "ticket-to-pr" }) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => root.unmount()); host.remove(); unmount = () => {} }
  // Keeps the view as the URL does.
  function Url() {
    const [now, setNow] = useState(start)
    view = now

    return <FlowsPage view={now} onView={setNow} nav={<nav />} />
  }
  // A new element each time, so the page renders again as it does when the feed changes.
  again = () => act(async () => root.render(<Url />))
  await again()
}

const rows = () => [...host.querySelectorAll<HTMLElement>("tr[data-flow]")]
const ids = () => rows().map(r => r.dataset.flow)
const row = (id: string) => host.querySelector<HTMLElement>(`tr[data-flow="${id}"]`)!
const toggle = (id: string) => row(id).querySelector<HTMLInputElement>("input[role=switch]")!
const button = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent === text)!
const click = (el: Element) => act(async () => (el as HTMLElement).click())
const panel = () => host.querySelector("section")!
const figures = () => Object.fromEntries([...panel().querySelectorAll("[data-figures] > div")].map(d => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]))

describe("the Flows page's list", () => {
  it("has a row for each Flow, the dearest first, with its trigger and figures", async () => {
    await mount()

    expect(ids()).toEqual(["ticket-to-pr", "research", "self-check"])
    expect([...row("ticket-to-pr").querySelectorAll("td")].slice(1).map(c => c.textContent)).toEqual(["Ticket to PRv9 · tracker · issue.queue", "", "21", "40%", "15.7m", "$10.00"])
    expect(rows().map(r => r.querySelector<HTMLElement>("[data-trigger]")!.dataset.trigger)).toEqual(["adapter", "cron", "manual"])
    expect(rows().map(r => r.querySelector<HTMLElement>("[data-rating]")?.dataset.rating)).toEqual(["poor", "good", undefined])
    expect(row("ticket-to-pr").querySelector('[role="img"]')!.getAttribute("aria-label")).toBe("21 Runs in 7 days")
    expect([...row("self-check").querySelectorAll("td")].slice(3).map(c => c.textContent)).toEqual(["0", "—", "—", "—"])
  })

  it("sorts by a column, and turns it round on a second click", async () => {
    await mount()
    await click(button("Runs"))
    expect(ids()).toEqual(["research", "ticket-to-pr", "self-check"])
    expect(button("Runs").closest("th")!.getAttribute("aria-sort")).toBe("descending")

    await click(button("Runs"))
    expect(ids()).toEqual(["self-check", "ticket-to-pr", "research"])
    expect(view).toMatchObject({ sort: "runs", reverse: true })

    await click(button("Flow"))
    expect(ids()).toEqual(["research", "self-check", "ticket-to-pr"])
    expect(button("Flow").closest("th")!.getAttribute("aria-sort")).toBe("ascending")
  })

  it("lists the Flows the search in the URL finds, and says when none match", async () => {
    await mount({ q: "check" })
    expect(ids()).toEqual(["self-check"])
    unmount()

    await mount({ q: "zzz" })
    expect(host.textContent).toContain("No Flow matches “zzz”.")
  })

  it("reads the figures of the period picked, 30 days to begin with", async () => {
    await mount()
    expect(flowStats).toHaveBeenLastCalledWith("30")
    expect(button("30 days").getAttribute("aria-pressed")).toBe("true")

    await click(button("7 days"))
    expect(flowStats).toHaveBeenLastCalledWith("7")
    expect(view.days).toBe("7")
  })

  it("reads the figures again when a Run starts or ends, and not otherwise", async () => {
    await mount()
    const reads: number[] = []
    const poll = async (change: Partial<RunSummary>) => {
      runs = [{ id: "r1", flowId: "research", flowVersion: 2, status: "running", startedAt: "2026-12-21T10:00:00Z", ...change }]
      await again()
      reads.push(flowStats.mock.calls.length)
    }
    await poll({})
    await poll({ spentUsd: 1 })
    await poll({ status: "succeeded" })

    expect(reads).toEqual([2, 2, 3])
  })

  it("lists a Flow whose file isn't valid, with a way to mend it", async () => {
    listed.mockResolvedValue([{ id: "ticket-to-pr", name: "Ticket to PR", ok: true, enabled: true }, { id: "odd", name: "odd", ok: false, enabled: true }])
    await mount()
    const broken = [...host.querySelectorAll("tr[data-broken]")]

    expect(broken.map(r => r.textContent)).toEqual(["oddnot valid"])
    expect(broken[0]!.querySelector("a")!.getAttribute("href")).toBe("#editor-odd")
  })

  it("says why the figures can't be read", async () => {
    flowStats.mockRejectedValue(new Error("/api/flows/stats: 500"))
    await mount()

    expect(host.querySelector("[role=alert]")!.textContent).toContain("/api/flows/stats: 500")
  })
})

describe("a Flow's switch", () => {
  it("isn't offered for a Subflow, which no trigger starts", async () => {
    flowStats.mockResolvedValue([selfCheck, { ...research, id: "review", name: "Review", kind: "subflow", enabled: true }, ticket])
    listed.mockResolvedValue([{
      id: "review", name: "Review", ok: true, enabled: true, kind: "subflow", usedBy: ["ticket-to-pr"],
      inputs: [{ key: "pr", type: "number", required: true }], outputs: [{ key: "approved", type: "boolean", value: "{{trigger.pr}}" }],
    }])
    await mount({ flow: "ticket-to-pr" })
    expect(row("review").querySelector("input[role=switch]")).toBeNull()
    expect(row("review").querySelector("td [data-subflow-mark]")).not.toBeNull()
    expect(row("review").querySelector("td")!.className).not.toContain("opacity-40")
    expect(toggle("ticket-to-pr")).not.toBeNull()
  })

  it("groups Subflows below the Flows, under a heading with their count", async () => {
    flowStats.mockResolvedValue([selfCheck, { ...research, id: "review", name: "Review", kind: "subflow", enabled: true }, ticket])
    listed.mockResolvedValue([{
      id: "review", name: "Review", ok: true, enabled: true, kind: "subflow", usedBy: ["ticket-to-pr"],
      inputs: [{ key: "pr", type: "number", required: true }], outputs: [{ key: "approved", type: "boolean", value: "{{trigger.pr}}" }],
    }])
    await mount({ flow: "ticket-to-pr" })
    expect(ids().at(-1)).toBe("review")
    const heading = host.querySelector<HTMLElement>("tr[data-group=subflows]")!
    expect(heading.textContent).toContain("Subflows")
    expect(heading.textContent).toContain("1")
    expect(heading.textContent).toContain("run only by another Flow's subflow Node")
    expect(rows().indexOf(row("review"))).toBeGreaterThan(rows().indexOf(row("ticket-to-pr")))
    expect(heading.compareDocumentPosition(row("review")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const under = row("review").querySelectorAll("td")[1]!.textContent!
    expect(under).toContain("pr")
    expect(under).toContain("approved:boolean")
    const used = row("review").querySelector<HTMLAnchorElement>("a[data-used-by]")!
    expect(used.textContent).toBe("ticket-to-pr")
    expect(used.getAttribute("href")).toContain("ticket-to-pr")
  })

  it("dims the row at once, posts, and doesn't pick the row", async () => {
    let answer = (_: SwitchResult) => {}
    setEnabled.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await mount({ flow: "research" })
    expect(row("research").dataset.off).toBe("true")

    await click(toggle("ticket-to-pr"))
    expect(setEnabled).toHaveBeenCalledWith("ticket-to-pr", false)
    expect(row("ticket-to-pr").dataset.off).toBe("true")
    expect(row("ticket-to-pr").querySelectorAll("td")[1]!.className).toContain("opacity-40")
    expect(view.flow).toBe("research")

    flowStats.mockResolvedValue([selfCheck, research, { ...ticket, enabled: false }])
    await act(async () => answer({ ok: true, enabled: false }))
    expect(toggle("ticket-to-pr").checked).toBe(false)
  })

  it("shows a Flow fl0 paused for failing, with a link to each failed Run, and switches it back on", async () => {
    flowStats.mockResolvedValue([selfCheck, { ...research, pausedBy: { by: "fl0 (2 failed Runs in a row)", runIds: ["run-a", "run-b"] } }, ticket])
    await mount()
    const paused = row("research").querySelector<HTMLElement>("[data-paused]")!

    expect(toggle("research").className).toContain("bg-error/30")
    expect(paused.textContent).toContain("Paused: 2 failed Runs in a row")
    expect([...paused.querySelectorAll("a")].map(a => a.getAttribute("href"))).toEqual(["#/runs/run-a", "#/runs/run-b"])
    expect(row("ticket-to-pr").querySelector("[data-paused]")).toBeNull()

    await click(toggle("research"))
    expect(setEnabled).toHaveBeenCalledWith("research", true)
  })

  it("takes one change at a time, and then reads the period on show", async () => {
    let answer = (_: SwitchResult) => {}
    setEnabled.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await mount()
    await click(toggle("ticket-to-pr"))
    await click(toggle("ticket-to-pr"))
    expect(setEnabled).toHaveBeenCalledTimes(1)

    await click(button("7 days"))
    await act(async () => answer({ ok: true, enabled: false }))
    expect(flowStats.mock.calls.map(([d]) => d)).toEqual(["30", "7", "7"])
  })

  it("moves back and says why when the server refuses", async () => {
    setEnabled.mockResolvedValue({ ok: false, error: "no database to keep the switch in" })
    await mount()
    await click(toggle("ticket-to-pr"))

    expect(toggle("ticket-to-pr").checked).toBe(true)
    expect(host.querySelector("[role=alert]")!.textContent).toBe("no database to keep the switch in")
  })
})

describe("the picked Flow's panel", () => {
  it("shows the Flow picked until another is, by a button the keyboard reaches", async () => {
    await mount()
    expect(panel().getAttribute("aria-label")).toBe("Ticket to PR")

    await click(row("research").querySelector("button")!)
    expect(panel().getAttribute("aria-label")).toBe("Research")
    expect(panel().textContent).toContain("research · v2 · 1 Node · budget $50.00 a Run · off")
    expect(row("research").querySelector("button")!.getAttribute("aria-pressed")).toBe("true")
  })

  it("links to the Editor and to the Flow's Runs", async () => {
    await mount()

    expect([...panel().querySelectorAll("a")].slice(0, 2).map(a => [a.textContent, a.getAttribute("href")])).toEqual([["Open in Editor", "#editor-ticket-to-pr"], ["Runs", "#/runs?flow=ticket-to-pr"]])
  })

  it("gives six figures, with what failed Runs cost in the error colour above 30%", async () => {
    await mount()

    expect(figures()).toEqual({ "Runs": "21", "succeeded": "40%", "median · p90 48.4m": "15.7m", "spent · $10.00 a Run": "$210", "per success": "$26.25", "spent on Runs that failed": "60%" })
    expect([...panel().querySelectorAll("[data-figures] dd")].at(-1)!.className).toContain("text-error")
    await click(row("research"))
    expect([...panel().querySelectorAll("[data-figures] dd")].at(-1)!.className).not.toContain("text-error")
  })

  it("shows how often each reviewer agent agreed with the person's first PR review, its false approves and cost", async () => {
    const counts = { runs: 6, paired: 6, agreed: 4, bothPass: 3, falseApproves: ["run-fa1", "run-fa2"], falseRejects: 0, bothFail: 1, truePassRate: 1, trueFailRate: 1 / 3, costPerRunUsd: 0.75 }
    flowStats.mockResolvedValue([selfCheck, research, { ...ticket, reviewers: [{ nodeId: "code-review", ...counts, byVersion: [{ flowVersion: 9, ...counts }] }] }])
    await mount()
    const row = panel().querySelector("[data-reviewer='code-review']")!

    expect(row.textContent).toContain("67% agreed")
    expect(row.textContent).toContain("✓ 3 of 3")
    expect(row.textContent).toContain("2 false ✓")
    expect(row.textContent).toContain("$0.75/Run")
    expect([...row.querySelectorAll("[data-false-approves] a")].map(a => a.getAttribute("href"))).toEqual(["#/runs/run-fa1", "#/runs/run-fa2"])
  })

  it("shows how Runs end, and links each reason to its Runs", async () => {
    await mount()

    expect(panel().querySelector("[data-ends]")!.textContent).toBe("8 succeeded9 failed3 stopped1 running")
    expect(panel().querySelector('[aria-label="8 succeeded, 9 failed, 3 stopped, 1 running"]')).not.toBeNull()
    expect([...panel().querySelectorAll("[data-reasons] a")].map(a => a.getAttribute("href"))).toEqual(["#/runs?flow=ticket-to-pr&ending=budget+spent&days=30", "#/runs?flow=ticket-to-pr&ending=build+failed&days=30"])
    expect(panel().querySelector("[data-money]")!.textContent).toBe("build$200")
  })

  it("compares versions with 5 Runs or more, marking the best and the live one", async () => {
    await mount()

    expect([...panel().querySelectorAll("[data-versions] tbody tr")].map(r => [...r.children].map(c => c.textContent))).toEqual([
      ["v9bestlive", "10", "60%▲2.0×", "10.0m▼50%", "$12.00▲3.0×"],
      ["v8", "2", "50%", "1.0m", "$1.00"],
      ["v7", "9", "30%", "20.0m", "$4.00"],
    ])
    expect([...panel().querySelectorAll<HTMLElement>("[data-delta]")].map(d => d.dataset.delta)).toEqual(["better", "better", "worse"])
  })

  it("draws the daily trend and names each version that went live in the period", async () => {
    await mount()

    expect([...panel().querySelectorAll("figure li")].map(li => li.textContent!.split(" ")[0])).toEqual(["v8", "v9"])
    expect(panel().querySelector("[data-week=success]")!.textContent).toContain("40%")
  })

  it("shows tokens as — before any were recorded, and per Run once they are", async () => {
    await mount()
    const tokens = () => Object.fromEntries([...panel().querySelectorAll("[data-tokens] > div")].map(d => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]))
    expect(tokens()).toEqual({ "input a Run": "—", "output a Run": "—", "cache hit rate": "—" })

    unmount()
    flowStats.mockResolvedValue([{ ...ticket, tokens: { input: 20_000, output: 3000, cacheRead: 60_000, cacheWrite: 0, runs: 2 } }])
    await mount()
    expect(tokens()).toEqual({ "input a Run": "10.0k", "output a Run": "1.5k", "cache hit rate": "75%" })
  })

  it("says how close Runs come to their budget, and how many hit it", async () => {
    flowStats.mockResolvedValue([{ ...ticket, budget: { runsWithBudget: 20, hit: 8, maxUsedPct: 100, medianUsedPct: 64 } }])
    await mount()

    expect(panel().querySelector("[data-budget]")!.textContent).toContain("8 of 20 hit budget")
    expect(panel().querySelector("[data-budget]")!.textContent).toContain("64%")
  })

  it("offers Start Run for a Flow that has never run", async () => {
    await mount({ flow: "self-check" })

    expect(panel().textContent).toContain("Never run.")
    expect([...panel().querySelectorAll("button")].map(b => b.textContent)).toEqual(["", "Start Run"])
    expect(panel().querySelector("dl")).toBeNull()
    expect(panel().querySelector("svg[role=img]")).toBeNull()
  })

  it("doesn't say never of a Flow that ran before the period", async () => {
    flowStats.mockResolvedValue([{ ...selfCheck, lastRunAt: "2026-11-01T00:00:00Z" }])
    await mount({ days: "7", flow: "self-check" })

    expect(panel().textContent).toContain("No Runs in the last 7 days.")
  })
})

describe("closing the panel", () => {
  it("clears the Flow picked, and picking one opens it again", async () => {
    await mount({ flow: "research", sort: "runs" })
    await click(host.querySelector("[aria-label='Close panel']")!)
    expect(panel()).toBeNull()
    expect(view).toEqual({ sort: "runs" })
    expect(host.querySelector("tr [aria-pressed=true]")).toBeNull()

    await click(row("ticket-to-pr"))
    expect(panel().getAttribute("aria-label")).toBe("Ticket to PR")
  })

  it("is closed until a Flow is picked", async () => {
    await mount({})
    expect(panel()).toBeNull()
  })
})

describe("the folder's agent slots", () => {
  it("shows the slots in use out of fl0.yaml's max, and each Provider's with a cap of its own", async () => {
    agentSlots.mockResolvedValue({ inUse: 2, max: 3, byProvider: { claude: { inUse: 2, max: 2 }, chatgpt: { inUse: 0 } }, holders: [], queued: [] })
    await mount({})
    const slots = host.querySelector('[aria-label="Agent slots"]')
    expect(slots?.textContent).toBe("Agent slots 2 / 3 · claude 2 / 2")
  })

  it("shows nothing when fl0.yaml sets no limit", async () => {
    await mount({})
    expect(host.querySelector('[aria-label="Agent slots"]')).toBeNull()
  })
})

describe("the folder's agent slots with only a Provider's cap", () => {
  it("shows that Provider's slots, with no total", async () => {
    agentSlots.mockResolvedValue({ inUse: 1, byProvider: { claude: { inUse: 1, max: 2 } }, holders: [], queued: [] })
    await mount({})
    expect(host.querySelector('[aria-label="Agent slots"]')?.textContent).toBe("Agent slots claude 1 / 2")
  })
})
