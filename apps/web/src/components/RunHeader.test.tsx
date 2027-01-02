// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { LimitsInForce } from "../lib/api.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { emptyOverlay, type RunOverlay } from "../lib/runOverlay.ts"
import { RunHeader } from "./RunHeader.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../lib/api.ts", () => ({ api: {}, socketUrl: (id: string) => `ws://test/ws/runs/${id}` }))

const run: RunSummary = { id: "r1", flowId: "f", flowVersion: 3, status: "running", startedAt: "2026-12-17T10:00:00.000Z", subject: "PROJ-12 Retry uploads on timeout" }
const overlay = (status: string): RunOverlay => ({ ...emptyOverlay("r1"), status, costUsd: 5.55, startedAt: "2026-12-17T10:00:00.000Z", finishedAt: "2026-12-17T10:11:51.000Z" })
const limits: LimitsInForce = { runId: "r1", spentUsd: 5.55, budget: { usd: 13, flowUsd: 13 }, nodes: {} } as LimitsInForce

let host: HTMLDivElement
let unmount = () => {}
afterEach(() => unmount())

function mount(status: string, extra: { limits?: LimitsInForce; listed?: string; subject?: string; pausedUntil?: string } = {}) {
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(<RunHeader run={{ ...run, status: extra.listed ?? status, ...(extra.subject && { subject: extra.subject }) }} flowName="ticket-to-pr" overlay={{ ...overlay(status), pausedUntil: extra.pausedUntil }} now={Date.parse("2026-12-17T10:11:51.000Z")} onLimitsChanged={() => {}} {...extra} />))
  unmount = () => { act(() => root.unmount()); host.remove() }
}

const button = (name: RegExp) => [...host.querySelectorAll("button")].find(b => name.test(`${b.getAttribute("aria-label") ?? ""} ${b.textContent ?? ""}`))

describe("RunHeader", () => {
  it("names the Flow, splits the subject into its ticket and title, and shows the status and time", () => {
    mount("failed")
    expect(host.textContent).toContain("ticket-to-pr")
    expect(host.querySelector(".badge.font-mono")?.textContent).toBe("PROJ-12")
    expect(host.textContent).toContain("Retry uploads on timeout")
    expect(host.textContent).toContain("failed")
    expect(host.textContent).toContain("11m 51s")
  })

  it.each(["#88 widgets/retry-uploads", "cron */15 * * * *"])("shows a subject that isn't a ticket, %s, plainly with no key badge", subject => {
    mount("failed", { subject })
    expect(host.querySelector(".badge.font-mono")).toBeNull()
    expect(host.textContent).toContain(subject)
  })

  it("says when a Run that met a usage limit goes on, in place of a waiting badge that asks for someone", () => {
    const until = new Date(2026, 11, 17, 14, 30).toISOString()
    mount("waiting", { pausedUntil: until })
    expect(host.querySelector("[data-paused]")?.textContent).toContain("14:30")
    expect(host.querySelector(".badge-warning")).toBeNull()
    expect(button(/Stop/)).toBeDefined()
  })

  it.each(["running", "waiting"])("has Stop and no Retry while the Run is %s", status => {
    mount(status)
    expect(button(/Stop/)).toBeDefined()
    expect(button(/Retry/)).toBeUndefined()
  })

  it.each(["failed", "stopped"])("has Retry and no Stop once the Run has %s", status => {
    mount(status)
    expect(button(/Retry/)).toBeDefined()
    expect(button(/Stop/)).toBeUndefined()
  })

  it("has Stop as soon as a retried Run goes again, while the polled list still says it failed", () => {
    mount("running", { listed: "failed" })
    expect(button(/Stop/)).toBeDefined()
  })

  it("has neither for a Run that succeeded", () => {
    mount("succeeded")
    expect(button(/Retry|Stop/)).toBeUndefined()
  })

  it("reads spent of the limit, and opens the Limit form on a click while the Run goes", () => {
    mount("running", { limits })
    const meter = host.querySelector<HTMLButtonElement>('button[aria-label="Spend"]')!
    expect(meter.textContent).toContain("$5.55 / $13")
    act(() => meter.click())
    expect(host.querySelector("form")).not.toBeNull()
  })

  it("reads what was spent alone when there is no limit, and offers no form once finished", () => {
    mount("failed")
    expect(host.textContent).toContain("$5.55")
    expect(host.textContent).not.toContain(" / ")
    expect(host.querySelector('button[aria-label="Spend"]')).toBeNull()
  })
})

describe("RunHeader of a child Run", () => {
  const parent: RunSummary = { id: "parent-run-1", flowId: "ticket", flowVersion: 1, status: "running", startedAt: "2026-12-17T09:00:00.000Z", subject: "FL0-251 The header shows the release" }
  const child: RunSummary = { ...run, subject: undefined, parent: { runId: parent.id, nodeId: "review", visit: 1 } }

  function mountChild(listed?: RunSummary) {
    const onParent = vi.fn()
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(<RunHeader run={child} flowName="Review the PR" parentRun={listed} parentFlowName="Ticket to PR" onParent={onParent} overlay={overlay("running")} now={Date.parse("2026-12-17T10:11:51.000Z")} onLimitsChanged={() => {}} />))
    unmount = () => { act(() => root.unmount()); host.remove() }

    return onParent
  }

  it("shows a breadcrumb to its parent, with its round, and opens the parent from it", () => {
    const onParent = mountChild(parent)
    const crumb = host.querySelector("nav[aria-label='Parent Run']")!

    expect(crumb.textContent).toContain("FL0-251")
    expect(crumb.textContent).toContain("Ticket to PR")
    expect(crumb.textContent).toContain("Review the PR")
    expect(crumb.textContent).toContain("round 2")
    act(() => crumb.querySelector("button")!.click())
    expect(onParent).toHaveBeenCalledWith("parent-run-1")
  })

  it("names an unloaded parent by its short id", () => {
    mountChild()

    expect(host.querySelector("nav[aria-label='Parent Run']")!.textContent).toContain("parent-r")
  })

  it("has no breadcrumb on a Run that isn't a child", () => {
    mount("running")

    expect(host.querySelector("nav[aria-label='Parent Run']")).toBeNull()
  })
})
