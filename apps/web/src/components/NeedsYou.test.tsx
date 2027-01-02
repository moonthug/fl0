// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { NeedsYouItem } from "../lib/needsYou.ts"
import { NeedsYouSection } from "./NeedsYou.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const now = Date.parse("2027-01-01T12:00:00Z")
const failed = (runId: string, cause: NeedsYouItem["cause"], extra: Partial<NeedsYouItem> = {}): NeedsYouItem =>
  ({ runId, flowId: "f", subject: `FL0-${runId} A ticket`, kind: "failed", at: "2027-01-01T11:58:00Z", cause, causeText: `${cause} happened`, ...extra })
const html = (items: NeedsYouItem[]) => renderToStaticMarkup(<NeedsYouSection items={items} now={now} onSelect={() => {}} onDismiss={async () => {}} />)
const buttons = (markup: string) => [...markup.matchAll(/<(?:button|a)[^>]*>(.*?)<\/(?:button|a)>/g)].map(m => m[1]!.replace(/<[^>]+>/g, "").trim()).filter(Boolean)

describe("NeedsYouSection", () => {
  it("isn't there when nothing needs you", () => {
    expect(html([])).toBe("")
  })

  it("lists each Run with what it is about, the cause, how long ago and its actions, main first", () => {
    const markup = html([failed("1", "out-of-tries", { pr: "https://github.com/acme/app/pull/1" }), failed("2", "budget"), failed("3", "merge-conflict", { pr: "https://github.com/acme/app/pull/3" }), failed("4", "other")])
    expect(markup).toContain("Needs you")
    expect(markup).toContain("FL0-1 A ticket")
    expect(markup).toContain("out-of-tries happened")
    expect(markup).toContain("2m ago")
    expect(buttons(markup)).toEqual([
      "Try again", "Open PR", "Dismiss",
      "Add to the budget", "Dismiss",
      "Open PR", "Retry", "Dismiss",
      "Retry", "Dismiss",
    ])
  })

  it("shows a waiting Run without its question or answers, and opens the Run on a click", async () => {
    const onSelect = vi.fn()
    const el = document.createElement("div")
    const root = createRoot(el)
    const waiting: NeedsYouItem = { runId: "w", flowId: "f", subject: "PROJ-1 A ticket", kind: "waiting", at: "2027-01-01T11:00:00Z", nodeId: "ask", question: "Ship it?", until: "2030-01-01T00:00:00Z", asks: [], options: { kind: "choice", choices: ["yes", "no"] } }
    await act(async () => root.render(<NeedsYouSection items={[waiting]} now={now} onSelect={onSelect} onDismiss={async () => {}} />))
    expect(el.textContent).toContain("PROJ-1 A ticket")
    expect(el.textContent).not.toContain("Ship it?")
    expect(el.querySelectorAll("button, input")).toHaveLength(0)

    await act(async () => el.querySelector<HTMLElement>("li > div")!.click())
    expect(onSelect).toHaveBeenCalledWith("w")
    root.unmount()
  })

  it("takes a dismissed row out", async () => {
    const onDismiss = vi.fn(async () => {})
    const el = document.createElement("div")
    const root = createRoot(el)
    await act(async () => root.render(<NeedsYouSection items={[failed("1", "other", { finishedAt: "2027-01-01T11:58:00.000Z" })]} now={now} onSelect={() => {}} onDismiss={onDismiss} />))
    const dismiss = [...el.querySelectorAll("button")].find(b => b.textContent === "Dismiss")!
    await act(async () => dismiss.click())
    expect(onDismiss).toHaveBeenCalledWith("1", "2027-01-01T11:58:00.000Z")
    root.unmount()
  })

  it("keeps the row and says why when the dismiss fails", async () => {
    const el = document.createElement("div")
    const root = createRoot(el)
    await act(async () => root.render(<NeedsYouSection items={[failed("1", "other")]} now={now} onSelect={() => {}} onDismiss={async () => { throw new Error("dismiss failed: 500") }} />))
    const dismiss = [...el.querySelectorAll("button")].find(b => b.textContent === "Dismiss")!
    await act(async () => dismiss.click())
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("dismiss failed: 500")
    expect(el.textContent).toContain("FL0-1 A ticket")
    root.unmount()
  })

  it("names a Run without a subject by its Flow, not its id", () => {
    const markup = html([failed("1", "other", { subject: undefined, flowName: "Agent smoke test" })])
    expect(markup).toContain("Agent smoke test")
    expect(markup).not.toContain("Run 1")
  })
})
