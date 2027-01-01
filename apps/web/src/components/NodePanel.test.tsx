// @vitest-environment happy-dom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Flow } from "@fl0/graph"
import type { Attempt, AttemptLogEntry } from "../lib/attempts.ts"
import { NodePanel } from "./NodePanel.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const start = "2026-12-20T08:00:00.000Z"
const at = (sec: number) => new Date(Date.parse(start) + sec * 1000).toISOString()

const longResult = Array.from({ length: 40 }, (_, i) => `diff line ${i + 1}`).join("\n")
const reviewLog = (n: number): AttemptLogEntry[] => [
  { kind: "text", text: `attempt ${n} checks the back-off`, at: at(0) },
  { kind: "tool", id: "a", tool: "Bash", input: "git diff main", at: at(2) },
  { kind: "tool-result", id: "a", text: longResult, at: at(2.4), durationMs: 400 },
  { kind: "tool", id: "g", tool: "Grep", input: "useFakeTimers", at: at(31) },
  { kind: "tool-result", id: "g", text: "no matches", at: at(31.1), durationMs: 100 },
  { kind: "tool", id: "b", tool: "Bash", input: "pnpm vitest run", at: at(33) },
  { kind: "tool-result", id: "b", text: "blocked: Bash(pnpm:*) is not in this Node's tools", error: true, at: at(33) },
  { kind: "text", text: "Not approved", at: at(118) },
]
const failed = (n: number): Attempt => ({
  attempt: n,
  startedAt: start,
  endedAt: at(122),
  input: { fields: { prompt: { template: "Review {{trigger.key}}", value: `Review PROJ-${n}`, refs: [{ ref: "trigger.key", value: `PROJ-${n}` }] } }, settings: { model: "opus" }, env: ["GH_TOKEN"] },
  log: { entries: reviewLog(n) },
  outcome: { kind: n < 3 ? "retrying" : "failed", reason: `still asks for a test (${n})`, cause: "agent:error_during_execution", costUsd: 0.77 },
})

const flow = {
  version: 1,
  id: "f",
  name: "f",
  nodes: [
    { id: "review", type: "agent", label: "Code review", prompt: "Review", retry: { maxAttempts: 3, intervalSec: 5, backoffRate: 2, maxDelaySec: 60, on: ["agent:error_during_execution"] }, output: { type: "object", required: ["approved"], properties: { approved: { type: "boolean" } } } },
    { id: "pr", type: "store", label: "Open PR", adapter: "github", op: "openPullRequest", args: {} },
  ],
  edges: [{ id: "e1", from: { node: "review", port: "out" }, to: { node: "pr", port: "in" } }],
} as unknown as Flow

let host: HTMLDivElement
let root: Root
let answer: Attempt[]
// Later pages of a log, by the cursor that asks for them.
let pages: Record<string, { entries: AttemptLogEntry[]; cursor?: string }>
// Reads that fail once, by cursor, or "attempts" for the list of attempts.
let failOnce: Set<string>
const scrolled = vi.fn()

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  Element.prototype.scrollIntoView = scrolled
  scrolled.mockClear()
  pages = {}
  failOnce = new Set()
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const cursor = new URL(url, "http://x").searchParams.get("cursor")
    const read = cursor ?? "attempts"
    if (failOnce.delete(read)) return new Response("{}", { status: 503 })

    return new Response(JSON.stringify(cursor ? pages[cursor] : { items: answer }))
  }))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const mount = async (attempts: Attempt[], props: Partial<Parameters<typeof NodePanel>[0]> = {}) => {
  answer = attempts
  await act(async () => root.render(<NodePanel runId="r1" nodeId="review" label="Code review" type="agent" flow={flow} {...props} />))
}
const tab = (name: string) => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.includes(name))!
const selected = () => host.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? ""
const part = () => host.querySelector<HTMLElement>('[role="tabpanel"]')!
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes(text))!

describe("NodePanel", () => {
  it("opens a failed agent Node on Process with its first error in view", async () => {
    await mount([failed(1), failed(2), failed(3)])
    expect(selected()).toContain("Process")
    const error = part().querySelector<HTMLElement>("[data-first-error]")!
    expect(error.textContent).toContain("blocked")
    expect(scrolled.mock.contexts).toContain(error)
  })

  it("opens a finished Node on Output, with its port, the Node it went to and its JSON against the schema", async () => {
    await mount([{ attempt: 1, startedAt: start, endedAt: at(70), log: { entries: [] }, outcome: { kind: "finished", port: "out", output: { approved: true }, costUsd: 0.42 } }])
    expect(selected()).toContain("Output")
    expect(part().textContent).toContain("finished")
    expect(part().textContent).toContain("out")
    expect(part().textContent).toContain("Open PR")
    expect(part().textContent).toContain('"approved": true')
    expect(part().textContent).toContain("matches its schema")
  })

  it("says why a failure happened and what the retry does", async () => {
    await mount([failed(1), failed(2), failed(3)])
    act(() => tab("Output").click())
    expect(part().textContent).toContain("still asks for a test (3)")
    expect(part().textContent).toContain("agent:error_during_execution")
    expect(part().textContent).toContain("up to 3 attempts")
  })

  it("shows a chip per attempt, the latest picked, and a chip switches the whole panel", async () => {
    await mount([failed(1), failed(2), failed(3)])
    const chips = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Attempt"] button')]
    expect(chips.map(c => c.textContent)).toEqual(["✕ 1", "✕ 2", "✕ 3"])
    expect(chips[2]!.getAttribute("aria-pressed")).toBe("true")
    expect(part().textContent).toContain("attempt 3 checks")

    act(() => chips[0]!.click())
    expect(part().textContent).toContain("attempt 1 checks")
    act(() => tab("Input").click())
    expect(part().textContent).toContain("PROJ-1")
    act(() => tab("Output").click())
    expect(part().textContent).toContain("still asks for a test (1)")
  })

  it("has no chips for a Node that ran once", async () => {
    await mount([failed(3)])
    expect(host.querySelector('[aria-label="Attempt"]')).toBeNull()
  })

  it("filters the Process, and folds and unfolds a long tool result", async () => {
    await mount([failed(3)])
    expect(button("tools").textContent).toContain("3")
    expect(button("errors").textContent).toContain("1")
    act(() => button("errors").click())
    expect(part().textContent).toContain("blocked")
    expect(part().textContent).not.toContain("git diff main")
    act(() => button("tools").click())
    expect(part().textContent).toContain("git diff main")
    expect(part().textContent).not.toContain("Not approved")

    expect(part().textContent).toContain("diff line 1")
    expect(part().textContent).not.toContain("diff line 20")
    act(() => button("34 more lines").click())
    expect(part().textContent).toContain("diff line 20")
  })

  it("folds a run of reads", async () => {
    const reads: AttemptLogEntry[] = ["a.ts", "b.ts", "c.ts"].flatMap((f, i): AttemptLogEntry[] => [{ kind: "tool", id: `r${i}`, tool: "Read", input: f, at: at(i) }, { kind: "tool-result", id: `r${i}`, text: "x", at: at(i) }])
    await mount([{ ...failed(1), log: { entries: reads } }])
    expect(part().textContent).toContain("3 reads: a.ts, b.ts, c.ts")
  })

  it("says an older Run's input was not recorded", async () => {
    await mount([{ ...failed(1), input: undefined }])
    act(() => tab("Input").click())
    expect(part().textContent).toContain("input not recorded")
  })

  it("shows the settings, env names masked and filled-in values on Input", async () => {
    await mount([failed(3)])
    act(() => tab("Input").click())
    expect(part().textContent).toContain("opus")
    expect(part().textContent).toContain("GH_TOKEN")
    expect(part().querySelector("mark")?.textContent).toBe("PROJ-3")
    expect(part().querySelector("mark")?.getAttribute("title")).toBe("{{trigger.key}}")
  })

  it("switches parts with keys 1, 2 and 3", async () => {
    await mount([failed(3)])
    const panel = host.querySelector<HTMLElement>("[data-node-panel]")!
    const key = (k: string) => act(() => { panel.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })) })
    key("1")
    expect(selected()).toContain("Input")
    key("3")
    expect(selected()).toContain("Output")
    key("2")
    expect(selected()).toContain("Process")
  })

  it("says which attempt a cached one reused, linked, in place of a Process", async () => {
    const reused: Attempt = { attempt: 2, startedAt: start, endedAt: at(1), log: { entries: [] }, outcome: { kind: "finished", output: { exitCode: 1, stdout: "", durationMs: 5 }, port: "fail", costUsd: 0, cached: { runId: "abcdef1234567890", attempt: 1 } } }
    await mount([reused], { nodeId: "gate", type: "gate", label: "Gate" })
    act(() => tab("Process").click())
    const said = part().querySelector<HTMLElement>("[data-reused]")!

    expect(said.textContent).toContain("reused from abcdef12/1")
    expect(said.querySelector("a")!.getAttribute("href")).toContain("abcdef1234567890")
  })

  it("follows a running Node, with a pill counting new lines once scrolled up", async () => {
    const running: Attempt = { attempt: 1, startedAt: start, log: { entries: reviewLog(1).slice(0, 1) }, outcome: { kind: "running" } }
    await mount([running], { version: 1, live: true })
    const list = part().querySelector<HTMLElement>("[data-process-list]")!
    Object.defineProperty(list, "scrollHeight", { value: 1000, configurable: true })
    Object.defineProperty(list, "clientHeight", { value: 100, configurable: true })
    list.scrollTop = 0
    act(() => { list.dispatchEvent(new Event("scroll")) })

    answer = [{ ...running, log: { entries: reviewLog(1) } }]
    await act(async () => root.render(<NodePanel runId="r1" nodeId="review" label="Code review" type="agent" flow={flow} version={2} live />))
    expect(button("new").textContent).toContain("↓ 4 new")
  })

  it("follows a running Node's log onto its later pages as they fill", async () => {
    const lines = reviewLog(1)
    const running: Attempt = { attempt: 1, startedAt: start, log: { entries: lines.slice(0, 1), cursor: "c1" }, outcome: { kind: "running" } }
    pages = { c1: { entries: lines.slice(1, 3) } }
    await mount([running], { version: 1, live: true })
    expect(part().textContent).toContain("git diff main")
    expect(part().textContent).not.toContain("useFakeTimers")

    // The page it read last fills up and the lines after it land on the next.
    pages = { c1: { entries: lines.slice(1, 5), cursor: "c2" }, c2: { entries: lines.slice(5) } }
    await act(async () => root.render(<NodePanel runId="r1" nodeId="review" label="Code review" type="agent" flow={flow} version={2} live />))
    await act(async () => {})
    expect(part().textContent).toContain("useFakeTimers")
    expect(part().textContent).toContain("Not approved")
    expect(part().textContent!.match(/git diff main/g)).toHaveLength(1)
  })

  it("loads the rest of a finished attempt's log a page at a time", async () => {
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    const lines = reviewLog(3)
    pages = { c1: { entries: lines.slice(7) } }
    await mount([{ ...failed(3), log: { entries: lines.slice(0, 7), cursor: "c1" } }])
    expect(part().textContent).not.toContain("Not approved")
    await act(async () => button("load more").click())
    expect(part().textContent).toContain("Not approved")
    expect([...host.querySelectorAll("button")].some(b => b.textContent === "load more")).toBe(false)
    await act(async () => button("copy").click())
    expect(writeText.mock.calls[0]![0]).toContain("said: Not approved")
  })

  it("reads a failed attempt's log on to its first error, and opens there", async () => {
    const lines = reviewLog(3)
    pages = { c1: { entries: lines.slice(3, 5), cursor: "c2" }, c2: { entries: lines.slice(5) } }
    await mount([{ ...failed(3), log: { entries: lines.slice(0, 3), cursor: "c1" } }])
    await act(async () => {})
    const error = part().querySelector<HTMLElement>("[data-first-error]")!
    expect(error.textContent).toContain("blocked")
    expect(scrolled.mock.contexts).toContain(error)
    expect(button("first error")).toBeDefined()
    expect(button("errors").textContent).toContain("1")
  })

  it("reads a followed attempt's last page once more when it ends, so its last lines show", async () => {
    const lines = reviewLog(1)
    const running: Attempt = { attempt: 1, startedAt: start, log: { entries: lines.slice(0, 1), cursor: "c1" }, outcome: { kind: "running" } }
    pages = { c1: { entries: lines.slice(1, 3) } }
    await mount([running], { version: 1, live: true })
    expect(part().textContent).not.toContain("Not approved")

    // Its last lines and its failure come in one read.
    pages = { c1: { entries: lines.slice(1) } }
    answer = [{ ...running, endedAt: at(122), outcome: { kind: "failed", reason: "out of tries" } }]
    await act(async () => root.render(<NodePanel runId="r1" nodeId="review" label="Code review" type="agent" flow={flow} version={2} live />))
    await act(async () => {})
    expect(part().textContent).toContain("blocked")
    expect(part().textContent).toContain("Not approved")
  })

  it("stays on the part it opened on when a running Node finishes", async () => {
    const running: Attempt = { attempt: 1, startedAt: start, log: { entries: reviewLog(1) }, outcome: { kind: "running" } }
    await mount([running], { version: 1, live: true })
    expect(selected()).toContain("Process")
    answer = [{ ...running, endedAt: at(122), outcome: { kind: "finished", port: "out", output: { approved: true } } }]
    await act(async () => root.render(<NodePanel runId="r1" nodeId="review" label="Code review" type="agent" flow={flow} version={2} live />))
    expect(selected()).toContain("Process")
  })

  it("tints only where a {{ref}} was filled in, not the same text in the template's own words", async () => {
    const field = { template: "git diff main..{{branch}}", value: "git diff main..main", refs: [{ ref: "branch", value: "main" }] }
    await mount([{ ...failed(3), input: { fields: { prompt: field } } }])
    act(() => tab("Input").click())
    const marks = [...part().querySelectorAll("mark")]

    expect(marks.map(m => m.textContent)).toEqual(["main"])
    expect(marks[0]!.previousSibling?.textContent).toBe("git diff main..")
    expect(part().querySelector("pre")!.textContent).toBe("git diff main..main")
  })

  it("says only that input wasn't recorded, as a Node with nothing to record has none either", async () => {
    await mount([{ ...failed(1), input: undefined }])
    act(() => tab("Input").click())
    expect(part().textContent).toBe("input not recorded")
  })

  it("shows a log page that failed to load, keeps what it read, and reads on from there on retry", async () => {
    const lines = reviewLog(3)
    pages = { c1: { entries: lines.slice(3, 5), cursor: "c2" }, c2: { entries: lines.slice(5) } }
    failOnce.add("c2")
    await mount([{ ...failed(3), log: { entries: lines.slice(0, 3), cursor: "c1" } }])
    await act(async () => {})

    expect(part().querySelector('[role="alert"]')?.textContent).toContain("503")
    expect(part().textContent).toContain("useFakeTimers")
    await act(async () => button("retry").click())
    expect(part().querySelector('[role="alert"]')).toBeNull()
    expect(part().querySelector("[data-first-error]")?.textContent).toContain("blocked")
  })

  it("copies the whole Process, pages not yet loaded included, and says so only once the clipboard took it", async () => {
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    const lines = reviewLog(3)
    const finished: Attempt = { ...failed(3), log: { entries: lines.slice(0, 2), cursor: "c1" }, outcome: { kind: "finished", port: "out", output: { approved: true } } }
    pages = { c1: { entries: lines.slice(2, 5), cursor: "c2" }, c2: { entries: [{ kind: "text", text: "the very last line", at: at(200) }] } }
    await mount([finished])
    act(() => tab("Process").click())
    await act(async () => button("copy").click())

    expect(writeText.mock.calls[0]![0]).toContain("said: the very last line")
    expect(button("copy").textContent).toBe("copy ✓")

    writeText.mockRejectedValueOnce(new Error("denied"))
    await act(async () => button("copy").click())
    expect(button("copy").textContent).toBe("copy ✕")
  })

  it("shows a failed refresh beside what it last read, and reads again on retry", async () => {
    const running: Attempt = { attempt: 1, startedAt: start, log: { entries: reviewLog(1) }, outcome: { kind: "running" } }
    await mount([running], { version: 1, live: true })
    answer = [{ ...running, endedAt: at(122), outcome: { kind: "finished", port: "out", output: { approved: true } } }]
    failOnce.add("attempts")
    await act(async () => root.render(<NodePanel runId="r1" nodeId="review" label="Code review" type="agent" flow={flow} version={2} live />))
    await act(async () => {})

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("503")
    expect(part().textContent).toContain("attempt 1 checks the back-off")
    await act(async () => button("retry").click())
    expect(host.querySelector('[role="alert"]')).toBeNull()
    act(() => tab("Output").click())
    expect(part().textContent).toContain("finished")
  })

  it("copies the part shown", async () => {
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    await mount([failed(3)])
    await act(async () => button("copy").click())
    expect(writeText.mock.calls[0]![0]).toContain("+0.0s  said: attempt 3 checks the back-off")
    act(() => tab("Output").click())
    await act(async () => button("copy").click())
    expect(JSON.parse(writeText.mock.calls[1]![0])).toMatchObject({ kind: "failed" })
  })

  it("opens at the attempt and the part a link names", async () => {
    await mount([failed(1), failed(2), failed(3)], { attempt: 2, part: "input" })
    expect(host.querySelector("[data-node-panel]")!.getAttribute("aria-label")).toBe("Code review, attempt 2")
    expect(selected()).toContain("Input")
    expect(part().textContent).toContain("Review PROJ-2")
  })

  it("opens the latest attempt when the one linked to isn't there", async () => {
    await mount([failed(1), failed(2), failed(3)], { attempt: 7, part: "output" })
    expect(host.querySelector("[data-node-panel]")!.getAttribute("aria-label")).toBe("Code review, attempt 3")
    expect(selected()).toContain("Output")
  })

  it("follows a part given from outside, and says which part and attempt it moved to", async () => {
    const onShown = vi.fn()
    await mount([failed(1), failed(2), failed(3)], { part: "input", onShown })
    expect(selected()).toContain("Input")
    await mount([failed(1), failed(2), failed(3)], { part: "output", onShown })
    expect(selected()).toContain("Output")
    expect(onShown).not.toHaveBeenCalled()
    // A part tab names no attempt, so the panel still follows the latest.
    act(() => tab("Process").click())
    expect(onShown).toHaveBeenLastCalledWith(undefined, "process")
    act(() => host.querySelectorAll<HTMLButtonElement>('[aria-label="Attempt"] button')[0]!.click())
    expect(onShown).toHaveBeenLastCalledWith(1, "process")
    act(() => tab("Input").click())
    expect(onShown).toHaveBeenLastCalledWith(1, "input")
  })

  it("moves on to a retry's new attempt after a part tab was clicked on the running one", async () => {
    const running = (n: number): Attempt => ({ attempt: n, startedAt: start, log: { entries: reviewLog(n).slice(0, 1) }, outcome: { kind: "running" } })
    await mount([running(1)], { version: 1, live: true })
    act(() => tab("Input").click())
    await mount([{ ...failed(1), outcome: { kind: "retrying", reason: "red", costUsd: 0 } }, running(2)], { version: 2, live: true })
    expect(host.querySelector("[data-node-panel]")!.getAttribute("aria-label")).toBe("Code review, attempt 2")
  })

  it("copies a link to the attempt and part shown, only where asked to", async () => {
    await mount([failed(1), failed(2), failed(3)])
    expect([...host.querySelectorAll("button")].some(b => b.textContent === "copy link")).toBe(false)
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    await mount([failed(1), failed(2), failed(3)], { linkable: true })
    act(() => host.querySelectorAll<HTMLButtonElement>('[aria-label="Attempt"] button')[1]!.click())
    act(() => tab("Input").click())
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "copy link")!.click())
    expect(writeText).toHaveBeenLastCalledWith(`${location.origin}${location.pathname}#/runs/r1?node=review&attempt=2&part=input`)
  })

  it("shows what it is given under the Output part, and only there", async () => {
    await mount([failed(1), failed(2), failed(3)], { outputExtra: <p data-extra>against A</p> })
    expect(host.querySelector("[data-extra]")).toBeNull()
    act(() => tab("Output").click())
    expect(part().querySelector("[data-extra]")!.textContent).toBe("against A")
  })
})
