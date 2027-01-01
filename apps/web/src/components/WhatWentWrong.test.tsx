// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { Flow } from "@fl0/graph"
import { describe, expect, it, vi } from "vitest"

vi.mock("./RetryForm.tsx", () => ({ RetryForm: ({ preset, submitLabel }: { preset: string; submitLabel: string }) => <form data-preset={preset}><button type="submit">{submitLabel}</button></form> }))
// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const { WhatWentWrong } = await import("./WhatWentWrong.tsx")

const at = { x: 0, y: 0 }
const flow = Flow.parse({
  id: "f", name: "F", version: 1, policy: { budgetUsd: 5 },
  nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, { id: "build", type: "script", label: "Build", cmd: ["true"], ...at }, { id: "verdict", type: "decision", label: "What did the reviews say?", mode: "expr", expr: "true", ...at }],
  edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "b-v", from: { node: "build", port: "out" }, to: { node: "verdict", port: "in" } }],
})
const ev = (e: Record<string, unknown>, seq: number) => ({ seq, at: "", runId: "r", ...e }) as never
const events = [
  ev({ kind: "node.started", nodeId: "build" }, 1),
  ev({ kind: "node.finished", nodeId: "build", output: { url: "https://github.com/acme/app/pull/4" } }, 2),
  ev({ kind: "node.started", nodeId: "verdict" }, 3),
  ev({ kind: "node.started", nodeId: "build" }, 4),
  ev({ kind: "node.finished", nodeId: "verdict", output: { findings: ["name the test"] } }, 5),
]
const run = { id: "r", flowId: "f", flowVersion: 1, status: "failed", startedAt: "", reason: "Still a draft" }
const html = (retry: Record<string, unknown>, evs = events, reason = run.reason) =>
  renderToStaticMarkup(<WhatWentWrong run={{ ...run, reason }} events={evs} flow={flow} retry={{ retryable: true, from: "verdict", ...retry }} />)
const buttons = (markup: string) => [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(m => m[1]!.replace(/<[^>]+>/g, "").trim())

describe("WhatWentWrong", () => {
  it("heads with the cause and the Node it stopped at", () => {
    const markup = html({ spentEdge: "reviews-fail", cause: "out-of-tries", pr: "https://github.com/acme/app/pull/4" })
    expect(markup).toMatch(/<h2[^>]*>.*Out of tries.*What did the reviews say\?.*<\/h2>/)
  })

  it("shows the path with each Node's rounds", () => {
    expect(html({})).toMatch(/Build.*×2/)
  })

  it("shows what is still open only when there is any", () => {
    expect(html({})).toContain("name the test")
    expect(html({}, events.slice(0, 4))).not.toContain("Still open")
  })

  it("takes the cause and the pull request from the server, not from the Run's text", () => {
    expect(buttons(html({ cause: "other" }, events, "merge conflict with main"))).toEqual(["Retry", "Dismiss"])
  })

  it("fills the form in for the cause, then the actions with the main one first", () => {
    const out = html({ spentEdge: "reviews-fail", cause: "out-of-tries", pr: "https://github.com/acme/app/pull/4" })
    expect(out).toContain(`data-preset="out-of-tries"`)
    expect(buttons(out)).toEqual(["Try again", "Open PR", "Dismiss"])
    expect(buttons(html({ retryable: false, needs: "budget", cause: "budget", pr: "https://github.com/acme/app/pull/4" }))).toEqual(["Add to the budget", "Dismiss"])
    expect(buttons(html({ cause: "merge-conflict", pr: "https://github.com/acme/app/pull/4" }, events, "merge conflict with main"))).toEqual(["Retry", "Open PR", "Dismiss"])
    expect(buttons(html({ cause: "other" }, events, "build: broke"))).toEqual(["Retry", "Dismiss"])
  })

  it("shows for a Run stopped on its budget, sending Add to the budget, and not for one a person stopped", () => {
    const stopped = { ...run, status: "stopped", reason: "budget spent" }
    const budget = renderToStaticMarkup(<WhatWentWrong run={stopped} events={events} flow={flow} retry={{ retryable: false, needs: "budget", from: "verdict", cause: "budget" }} />)
    expect(budget).toContain("Budget spent")
    expect(budget).toContain(`data-preset="budget"`)
    expect(buttons(budget)[0]).toBe("Add to the budget")
    expect(renderToStaticMarkup(<WhatWentWrong run={{ ...stopped, reason: "stopped by alex" }} events={events} flow={flow} retry={{ retryable: true, from: "verdict", cause: "other" }} />)).toBe("")
  })

  it("says Dismissed only once the server took it, and why when it didn't", async () => {
    const el = document.createElement("div")
    const root = createRoot(el)
    const click = async (onDismiss: () => Promise<void>) => {
      await act(async () => root.render(<WhatWentWrong key={String(onDismiss)} run={run} events={events} flow={flow} retry={{ retryable: true, from: "verdict", cause: "other" }} onDismiss={onDismiss} />))
      await act(async () => [...el.querySelectorAll("button")].find(b => b.textContent === "Dismiss")!.click())
    }
    await click(async () => { throw new Error("dismiss failed: 500") })
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("dismiss failed: 500")
    expect(el.textContent).not.toContain("Dismissed from Needs you")

    await click(async () => {})
    expect(el.textContent).toContain("Dismissed from Needs you")
    expect(el.querySelector('[role="alert"]')).toBeNull()
    root.unmount()
  })

  it("gives the cause in the server's words, without naming again the Node the heading names", () => {
    const out = html({ cause: "other", causeText: "What did the reviews say?: exited 3: disk is full" }, events, "verdict: exited 3: disk is full")
    expect(out).toContain("exited 3: disk is full")
    expect(out).not.toContain("verdict:")
    expect(out).not.toContain("say?: exited")
  })
})
