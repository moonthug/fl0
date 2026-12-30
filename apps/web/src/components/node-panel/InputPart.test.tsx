// @vitest-environment happy-dom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Attempt } from "../../lib/attempts.ts"
import { InputPart } from "./InputPart.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const template = "Plan:\n{{nodes.triage.output.plan}}\nReview {{trigger.key}}\nKeep it short."
const attempt = (n: number, value: string, refs: { ref: string; value: string }[]): Attempt => ({
  attempt: n,
  startedAt: "2026-12-20T08:00:00.000Z",
  input: { fields: { prompt: { template, value, refs } } },
  log: { entries: [] },
  outcome: { kind: "failed" },
})
const refs = [{ ref: "nodes.triage.output.plan", value: "fix the back-off" }, { ref: "trigger.key", value: "PROJ-1" }, { ref: "trigger.url", value: "https://tracker.test/PROJ-1" }]
const first = attempt(1, "Plan:\nfix the back-off\nReview PROJ-1\nKeep it short.", refs)
const second = attempt(2, "Plan:\nfix the back-off\nReview PROJ-1\nAdd a test.", refs)

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const show = (props: Parameters<typeof InputPart>[0]) => act(() => root.render(<InputPart {...props} />))
const toggle = () => [...host.querySelectorAll("button")].find(b => b.textContent?.startsWith("Δ"))

describe("InputPart", () => {
  it("names each tinted value's template ref, and clicking a Node's value traces it", () => {
    const onTrace = vi.fn()
    show({ attempt: first, onTrace, nodeOf: id => (id === "triage" ? { label: "Triage", type: "agent" } : undefined) })
    const traced = host.querySelector<HTMLElement>('pre [title="{{nodes.triage.output.plan}}"]')!
    expect(traced.textContent).toBe("fix the back-off")
    act(() => traced.click())
    expect(onTrace).toHaveBeenCalledWith("triage")
  })

  it("links a trigger value to its ticket", () => {
    show({ attempt: first })
    const link = host.querySelector<HTMLAnchorElement>('pre a[title="{{trigger.key}}"]')!
    expect(link.href).toBe("https://tracker.test/PROJ-1")
    expect(link.target).toBe("_blank")
  })

  it("links a trigger value by the Run's trigger payload when the field has no URL ref", () => {
    const only: Attempt = { ...first, input: { fields: { prompt: { template: "Review {{trigger.issue.key}}", value: "Review PROJ-9", refs: [{ ref: "trigger.issue.key", value: "PROJ-9" }] } } } }
    show({ attempt: only, trigger: { issue: { key: "PROJ-9", url: "https://tracker.test/PROJ-9" } } })
    expect(host.querySelector<HTMLAnchorElement>('pre a[title="{{trigger.issue.key}}"]')!.href).toBe("https://tracker.test/PROJ-9")
    expect(host.querySelector('[aria-label="sources"] a')!.getAttribute("href")).toBe("https://tracker.test/PROJ-9")
  })

  it("lists each ref under the prompt with where it points", () => {
    const onTrace = vi.fn()
    show({ attempt: first, onTrace, nodeOf: id => (id === "triage" ? { label: "Triage", type: "agent" } : undefined) })
    const sources = host.querySelector<HTMLElement>('[aria-label="sources"]')!
    expect(sources.textContent).toContain("{{nodes.triage.output.plan}}")
    expect(sources.textContent).toContain("Triage · Output")
    expect(sources.textContent).toContain("{{trigger.key}}")
    act(() => [...sources.querySelectorAll("button")].find(b => b.textContent?.includes("Triage"))!.click())
    expect(onTrace).toHaveBeenCalledWith("triage")
  })

  it("has no Δ toggle on attempt 1", () => {
    show({ attempt: first })
    expect(toggle()).toBeUndefined()
  })

  it("diffs each field against the attempt before when Δ is on", () => {
    const before = attempt(1, "Plan:\nfix the back-off\nReview PROJ-1\nKeep it short.", refs)
    const after = attempt(2, "Plan:\nfix the back-off\nReview PROJ-1\nKeep it short.\nAdd a test.", refs)
    show({ attempt: after, previous: { ...before, input: { fields: { prompt: { template, refs, value: "Plan:\nfix the back-off\nold line\nReview PROJ-1\nKeep it short." } } } } })
    expect(toggle()!.textContent).toBe("Δ vs attempt 1")
    act(() => toggle()!.click())
    const added = [...host.querySelectorAll("[data-diff=added]")].map(l => l.textContent)
    const removed = [...host.querySelectorAll("[data-diff=removed]")].map(l => l.textContent)
    expect(added).toEqual(["+ Add a test."])
    expect(removed).toEqual(["− old line"])
    expect(host.textContent).toContain("1 line added, 1 removed since attempt 1")
  })

  it("counts a changed line, and says when nothing changed", () => {
    show({ attempt: second, previous: first })
    act(() => toggle()!.click())
    expect(host.textContent).toContain("1 line changed since attempt 1")
    show({ attempt: { ...second, attempt: 3 }, previous: second })
    expect(host.textContent).toContain("no change since attempt 2")
  })

  it("shows the env fl0 set as chips, then one chip counting the server's own", () => {
    show({ attempt: { ...first, input: { fields: {}, env: ["FL0_RUN_ID", "GIT_AUTHOR_NAME"], inherited: 57 } } })
    const chips = [...host.querySelectorAll(".badge")].map(c => c.textContent)
    expect(chips).toEqual(["FL0_RUN_ID ••••", "GIT_AUTHOR_NAME ••••", "+57 inherited"])
  })

  it("shows an older attempt's flat env list as it was, with no inherited chip", () => {
    show({ attempt: { ...first, input: { fields: {}, env: ["HOME", "PATH", "TERM_PROGRAM"] } } })
    const chips = [...host.querySelectorAll(".badge")].map(c => c.textContent)
    expect(chips).toEqual(["HOME ••••", "PATH ••••", "TERM_PROGRAM ••••"])
    expect(host.textContent).not.toContain("inherited")
  })
})
