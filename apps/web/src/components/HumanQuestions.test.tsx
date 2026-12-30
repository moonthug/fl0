// @vitest-environment happy-dom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RunSummary } from "../lib/runLog.ts"
import { HumanQuestions } from "./HumanQuestions.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = new Date("2026-12-10T12:00:00.000Z")
const inMinutes = (m: number) => new Date(NOW.getTime() + m * 60_000).toISOString()

const answer = vi.fn()
vi.mock("../lib/api.ts", () => ({
  api: {
    answer: (...args: unknown[]) => answer(...args),
    runFlow: async () => ({ exact: true, flow: { name: "Bug to PR", nodes: [1, 2, 3, 4, 5].map(n => ({ id: `ask${n}`, label: `Question ${n}` })), edges: [] } }),
  },
  socketUrl: (id: string) => `ws://test/${id}`,
}))

let runs: RunSummary[] = []
vi.mock("../lib/useRuns.ts", () => ({ useRuns: () => ({ runs }) }))

// A socket the test feeds events to, by Run.
class FakeSocket {
  static open = new Map<string, FakeSocket>()
  onmessage?: (m: { data: string }) => void
  onclose?: () => void
  constructor(readonly url: string) { FakeSocket.open.set(url.replace("ws://test/", ""), this) }
  close() {}
}

const run = (n: number): RunSummary => ({ id: `r${n}`, flowId: "bug-to-pr", flowVersion: 1, status: "waiting", startedAt: NOW.toISOString(), subject: `PROJ-${n} Retry uploads` })

let root: Root
let host: HTMLElement

async function show(questions: { n: number; until?: string; options?: unknown; asks?: unknown[]; before?: unknown[] }[]) {
  runs = questions.map(q => run(q.n))
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<HumanQuestions />))
  await act(async () => {
    for (const q of questions) {
      const send = (e: object) => FakeSocket.open.get(`r${q.n}`)!.onmessage!({ data: JSON.stringify({ runId: `r${q.n}`, ...e }) })
      for (const e of q.before ?? []) send(e as object)
      send({ kind: "node.started", nodeId: `ask${q.n}` })
      send({ kind: "node.waiting", seq: 10 * q.n, nodeId: `ask${q.n}`, question: `Ship PROJ-${q.n}?`, until: q.until ?? inMinutes(120), ...(q.options !== undefined && { options: q.options }), asks: q.asks ?? [] })
    }
  })
}

const buttons = (name: string | RegExp) => [...host.querySelectorAll("button")].filter(b => (typeof name === "string" ? b.textContent?.includes(name) || b.getAttribute("aria-label") === name : name.test(b.textContent ?? "")))
const chip = (n: number) => host.querySelector<HTMLButtonElement>(`button[data-chip="r${n}/ask${n}"]`)
const dialogs = () => [...document.querySelectorAll<HTMLElement>("[role=dialog]")]
const dialog = (n: number) => dialogs().find(d => d.getAttribute("aria-label") === `Question ${n}`)
const click = async (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click() })
const inside = (el: Element | undefined, label: string) => el?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(NOW)
  vi.stubGlobal("WebSocket", FakeSocket)
  FakeSocket.open.clear()
  answer.mockReset().mockResolvedValue({ ok: true })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const choice = { kind: "choice", choices: ["Ship it", "Hold"] }

describe("the question dock", () => {
  it("shows three questions as three chips, with the Node's label, Flow and ticket key, and nothing open", async () => {
    await show([{ n: 1 }, { n: 2 }, { n: 3 }])

    expect([1, 2, 3].map(n => chip(n)?.textContent)).toEqual([1, 2, 3].map(n => expect.stringMatching(new RegExp(`Question ${n}.*Bug to PR.*·.*PROJ-${n}.*2h`))))
    expect(dialogs()).toEqual([])
  })

  it("opens a chip as its window, and two can be open at once", async () => {
    await show([{ n: 1, options: choice }, { n: 2 }, { n: 3 }])
    await click(chip(1))

    expect(dialog(1)?.textContent).toContain("Ship PROJ-1?")
    expect(dialog(1)?.textContent).toContain("Open the Run ↗")
    expect(dialog(1)?.querySelector("a")?.getAttribute("href")).toBe("#/runs/r1?node=ask1")
    expect(chip(1)).toBeNull()

    await click(chip(2))
    expect(dialogs()).toHaveLength(2)
  })

  it("minimises a window back to its chip", async () => {
    await show([{ n: 1 }])
    await click(chip(1))
    await click(inside(dialog(1), "Minimise"))

    expect(dialogs()).toEqual([])
    expect(chip(1)).not.toBeNull()
  })

  it("maximises a window with what led to it and where else it was asked, and Restore or Esc puts it back", async () => {
    const before = [{ kind: "node.started", nodeId: "review" }, { kind: "node.log", nodeId: "review", entry: { kind: "text", text: "Code review approved the change" } }, { kind: "node.finished", nodeId: "review" }]
    await show([{ n: 1, options: choice, asks: [{ channel: "ui", ref: {} }, { channel: "slack", ref: {} }], before }, { n: 2 }])
    await click(chip(1))
    await click(inside(dialog(1), "Maximise"))

    const max = dialog(1)!
    expect(inside(max, "Restore")).not.toBeNull()
    expect(max.textContent).toContain("also asked on slack")
    expect(max.textContent).toContain("PROJ-1")
    expect(max.textContent).toContain("Retry uploads")
    expect(max.textContent).toContain("Code review approved the change")
    expect(max.querySelector("textarea")).not.toBeNull()
    expect(chip(2)).not.toBeNull()

    await click(inside(max, "Restore"))
    expect(inside(dialog(1), "Maximise")).not.toBeNull()
    expect(dialog(1)?.textContent).not.toContain("also asked on")

    await click(inside(dialog(1), "Maximise"))
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })) })
    expect(inside(dialog(1), "Maximise")).not.toBeNull()
  })

  it("posts a choice, and the question's chip goes", async () => {
    await show([{ n: 1, options: choice }, { n: 2 }])
    await click(chip(1))
    await click(buttons("Ship it")[0])

    expect(answer).toHaveBeenCalledWith("r1", "ask1", "Ship it", 10)
    expect(dialogs()).toEqual([])
    expect(chip(1)).toBeNull()
    expect(chip(2)).not.toBeNull()
  })

  it("Something else… maximises the window and focuses the box for an answer in one's own words", async () => {
    await show([{ n: 1, options: choice }])
    await click(chip(1))
    await click(buttons("Something else…")[0])

    expect(inside(dialog(1), "Restore")).not.toBeNull()
    expect(document.activeElement).toBe(dialog(1)?.querySelector("textarea"))
  })

  it("shows the error badge with under 15 minutes left", async () => {
    await show([{ n: 1, until: inMinutes(8) }, { n: 2 }])

    expect(chip(1)?.querySelector(".badge")?.className).toContain("badge-error")
    expect(chip(1)?.textContent).toContain("8m")
    expect(chip(2)?.querySelector(".badge")?.className).not.toContain("badge-error")
  })

  it("folds a fifth question into +1 more, whose list opens it", async () => {
    await show([1, 2, 3, 4, 5].map(n => ({ n })))

    expect([1, 2, 3, 4].map(n => chip(n) !== null)).toEqual([true, true, true, true])
    expect(chip(5)).toBeNull()
    expect(buttons("+1 more")).toHaveLength(1)

    await click(host.querySelector('[data-more] button[data-row="r5/ask5"]'))
    expect(dialog(5)).toBeDefined()
  })

  it("folds more chips into +N more while a window is open, so the dock stays one row", async () => {
    await show([1, 2, 3, 4].map(n => ({ n })))
    expect(buttons("+1 more")).toHaveLength(0)

    await click(chip(1))

    expect([2, 3].map(n => chip(n) !== null)).toEqual([true, true])
    expect(chip(4)).toBeNull()
    expect(buttons("+1 more")).toHaveLength(1)
  })

  it("carries what's typed from the window into the maximised view", async () => {
    await show([{ n: 1 }])
    await click(chip(1))
    const box = dialog(1)!.querySelector("textarea")!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "Ship it on Monday")
      box.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await click(inside(dialog(1), "Maximise"))

    expect(dialog(1)!.querySelector("textarea")!.value).toBe("Ship it on Monday")
    await click(inside(dialog(1), "Send"))
    expect(answer).toHaveBeenCalledWith("r1", "ask1", "Ship it on Monday", 10)
  })

  it("shows a refused answer's error in the window", async () => {
    answer.mockResolvedValue({ ok: false, error: "the question has timed out" })
    await show([{ n: 1, options: choice }])
    await click(chip(1))
    await click(buttons("Hold")[0])

    expect(dialog(1)?.textContent).toContain("the question has timed out")
  })

  it("drops a question answered elsewhere", async () => {
    await show([{ n: 1 }, { n: 2 }])
    await click(chip(1))
    await act(async () => FakeSocket.open.get("r1")!.onmessage!({ data: JSON.stringify({ runId: "r1", kind: "node.answered", nodeId: "ask1" }) }))

    expect(dialogs()).toEqual([])
    expect(chip(1)).toBeNull()
  })
})
