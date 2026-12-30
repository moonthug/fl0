// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RunSummary } from "../lib/runLog.ts"
import { RetryButton } from "./RetryButton.tsx"

const api = vi.hoisted(() => ({ retryInfo: vi.fn(), limits: vi.fn(), run: vi.fn(), runFlow: vi.fn(), retry: vi.fn() }))
vi.mock("../lib/api.ts", () => ({ api }))
const announceRetry = vi.hoisted(() => vi.fn())
vi.mock("../lib/useRun.ts", () => ({ announceRetry }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const flow = {
  id: "ticket", name: "Ticket to PR",
  nodes: [
    { id: "start", type: "trigger", label: "Ticket ready" },
    { id: "build", type: "agent", label: "Build" },
    { id: "review", type: "agent", label: "Code review", retry: { maxAttempts: 3 } },
    { id: "comment", type: "store", label: "Comment on PR" },
  ],
  edges: [{ id: "e1", from: "start", to: "build" }, { id: "e2", from: "build", to: "review" }, { id: "e3", from: "run", to: "comment", port: "error" }],
}
let seq = 0
const ev = (kind: string, more: Record<string, unknown> = {}) => ({ runId: "r1", seq: ++seq, at: "2026-12-17T09:00:00Z", kind, ...more })
const ran = (...ids: string[]) => ids.flatMap(nodeId => [ev("node.started", { nodeId }), ev("node.finished", { nodeId, costUsd: 1 })])
const events = [...ran("start", "build"), ev("node.started", { nodeId: "review" }), ev("node.failed", { nodeId: "review", reason: "boom" })]

const run = (status: string): RunSummary => ({ id: "r1", flowId: "ticket", flowVersion: 3, status, startedAt: "2026-12-17T09:00:00Z", subject: "PROJ-12 Retry uploads" })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  location.hash = ""
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  api.retryInfo.mockResolvedValue({ retryable: true, from: "review", kept: 2 })
  api.limits.mockResolvedValue({ spentUsd: 4.8, budget: { usd: 13, flowUsd: 13 }, nodes: { review: { maxAttempts: 3, flow: { maxAttempts: 3 } } } })
  api.run.mockResolvedValue({ ...run("failed"), events })
  api.runFlow.mockResolvedValue({ flow, exact: true })
  api.retry.mockResolvedValue({ ok: true, runId: "r1" })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.clearAllMocks()
})

const show = (status: string) => act(() => root.render(<RetryButton run={run(status)} />))
const button = (name: string) => [...host.querySelectorAll("button")].find(b => b.textContent?.includes(name)) as HTMLButtonElement | undefined
const field = (label: string) => host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement & HTMLSelectElement

const open = async (status = "failed") => {
  show(status)
  await act(async () => button("Retry")!.click())
}

const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })

describe("RetryButton", () => {
  it("shows on a Run that failed, is stuck or was stopped, and on no other", () => {
    for (const status of ["failed", "stuck", "stopped"]) {
      show(status)
      expect(button("Retry"), status).toBeDefined()
    }
    for (const status of ["succeeded", "running", "waiting"]) {
      show(status)
      expect(button("Retry"), status).toBeUndefined()
    }
  })

  it("opens a form filled in: the stopping Node first, the budget, the attempts and what is kept", async () => {
    await open()

    expect(host.textContent).toContain("Retry PROJ-12")
    expect([...field("From Node").options].map(o => o.value)).toEqual(["review", "start", "build"])
    expect(field("From Node").value).toBe("review")
    expect(field("Run budget").value).toBe("13")
    expect(host.textContent).toContain("$4.80 spent")
    expect(field("Attempts").value).toBe("3")
    expect(host.textContent).toContain("Flow: 3")
    expect(host.textContent).toContain("Keeps 2 finished Nodes and the Run's worktree. Code review runs again from its start.")
    expect(host.textContent).not.toContain("failure path")
  })

  it("after a limit stop, says the default Node is where the limit stopped it and that Edge counts start again", async () => {
    api.retryInfo.mockResolvedValue({ retryable: true, from: "build", kept: 1, limitEdge: "review-build" })
    await open("stuck")

    expect(field("From Node").value).toBe("build")
    expect(field("From Node").options[0]!.textContent).toBe("Build · where the limit stopped it")
    expect(host.textContent).toContain("Edge counts start again from 0")
  })

  it("after any other stop, says only where it stopped", async () => {
    await open()

    expect(field("From Node").options[0]!.textContent).toBe("Code review · where it stopped")
    expect(host.textContent).not.toContain("Edge counts")
  })

  it("after a budget stop, needs a budget above what was spent before it retries", async () => {
    api.retryInfo.mockResolvedValue({ retryable: false, from: "review", kept: 2, needs: "budget", reason: "spent its budget" })
    api.limits.mockResolvedValue({ spentUsd: 12.51, budget: { usd: 13, flowUsd: 13 }, nodes: {} })
    await open("stopped")

    expect(field("Run budget").required).toBe(true)
    expect(field("Run budget").value).toBe("20")
    await type(field("Run budget"), "12")
    expect(button("Retry Run")!.disabled).toBe(true)
    await type(field("Run budget"), "14")
    expect(button("Retry Run")!.disabled).toBe(false)
  })

  it("says what the failure path already did", async () => {
    api.run.mockResolvedValue({ ...run("failed"), events: [...events, ev("edge.taken", { edgeId: "e3", traversal: 1 }), ...ran("comment")] })
    await open()

    expect(host.textContent).toContain("This Run already ran its failure path: Comment on PR.")
  })

  it("shows a refusal from the server in its own words", async () => {
    api.retry.mockResolvedValue({ ok: false, error: "run r1: its worktree was removed and its branch is gone" })
    await open()
    await act(async () => button("Retry Run")!.click())

    expect(host.querySelector('[role="alert"]')?.textContent).toBe("run r1: its worktree was removed and its branch is gone")
    expect(location.hash).toBe("")
  })

  it("sends only the shown Node's attempts, never one left cleared on another Node", async () => {
    await open()
    await type(field("Attempts"), "")
    await act(async () => {
      field("From Node").value = "build"
      field("From Node").dispatchEvent(new Event("change", { bubbles: true }))
    })
    await type(field("Attempts"), "2")
    await act(async () => button("Retry Run")!.click())

    expect(api.retry).toHaveBeenCalledWith("r1", { from: "build", nodes: { build: { maxAttempts: 2 } } })
  })

  it("leaves the server's default From Node to the server", async () => {
    await open()
    await act(async () => button("Retry Run")!.click())

    expect(api.retry).toHaveBeenCalledWith("r1", {})
  })

  it("posts the chosen values and goes to the Run", async () => {
    await open()
    await act(async () => {
      field("From Node").value = "build"
      field("From Node").dispatchEvent(new Event("change", { bubbles: true }))
    })
    await type(field("Run budget"), "18")
    await act(async () => button("Retry Run")!.click())

    expect(api.retry).toHaveBeenCalledWith("r1", { from: "build", budgetUsd: 18 })
    expect(location.hash).toBe("#/runs/r1")
    expect(announceRetry).toHaveBeenCalledWith("r1")
  })

  it("hides Attempts for a Node that takes no retries, and still retries from it without them", async () => {
    await open()
    await type(field("Attempts"), "5")
    await act(async () => {
      field("From Node").value = "start"
      field("From Node").dispatchEvent(new Event("change", { bubbles: true }))
    })

    expect(field("Attempts")).toBeNull()
    expect(host.textContent).not.toContain("Attempts")
    expect(button("Retry Run")!.disabled).toBe(false)
    await act(async () => button("Retry Run")!.click())

    expect(api.retry).toHaveBeenCalledWith("r1", { from: "start" })
  })

  it("shows why the server won't retry a Run, and offers no Retry Run, when the reason isn't its budget", async () => {
    api.retryInfo.mockResolvedValue({ retryable: false, reason: "run r1 stopped before any Node started; there is nothing to retry" })
    api.run.mockResolvedValue({ ...run("stopped"), events: [] })
    await open("stopped")

    expect(host.querySelector('[role="alert"]')?.textContent).toBe("run r1 stopped before any Node started; there is nothing to retry")
    expect(button("Retry Run")).toBeUndefined()
  })

  it("shows the server's refusal even when the Run's Flow can't be read", async () => {
    api.retryInfo.mockResolvedValue({ retryable: false, reason: "run r1's Flow version 3 can't be found" })
    api.runFlow.mockRejectedValue(new Error("not found"))
    api.limits.mockRejectedValue(new Error("not found"))
    await open()

    expect(host.querySelector('[role="alert"]')?.textContent).toBe("run r1's Flow version 3 can't be found")
    expect(button("Retry Run")).toBeUndefined()
  })
})
