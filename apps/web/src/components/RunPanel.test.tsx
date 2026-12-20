import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { RunEventView } from "../lib/runLog.ts"
import { overlayOf } from "../lib/runOverlay.ts"
import { RunPanel } from "./RunPanel.tsx"

const ev = (e: Record<string, unknown>, at = "2026-12-17T10:00:00.000Z") => ({ runId: "r1", seq: 0, at, ...e }) as RunEventView

const overlay = overlayOf("r1", [
  ev({ kind: "run.started" }),
  ev({ kind: "node.started", nodeId: "plan" }),
  ev({ kind: "node.finished", nodeId: "plan", costUsd: 1.234 }),
  ev({ kind: "node.started", nodeId: "build" }),
  ev({ kind: "node.failed", nodeId: "build", reason: "tests red", costUsd: 0.5 }),
  ev({ kind: "node.started", nodeId: "ask" }),
  ev({ kind: "node.waiting", nodeId: "ask", until: "2026-12-18T00:00:00.000Z" }),
  ev({ kind: "node.started", nodeId: "nudge" }),
  ev({ kind: "node.waiting", nodeId: "nudge", until: "2026-12-18T00:00:00.000Z" }),
  ev({ kind: "node.timed-out", nodeId: "nudge", reason: "no answer" }),
  ev({ kind: "run.finished", status: "failed" }, "2026-12-17T10:02:05.000Z"),
])

const labels = { plan: "Plan it", build: "Build it", ask: "Ask Alex", nudge: "Nudge" }

describe("RunPanel", () => {
  const html = renderToStaticMarkup(<RunPanel overlay={overlay} labelOf={id => labels[id as keyof typeof labels] ?? id} now={0} onClose={() => {}} />)

  it("lists each Node the Run reached in order, classed by how it went, with the one left waiting as stopped", () => {
    const steps = [...html.matchAll(/<li class="(step[^"]*)"[^>]*>([^<]*)/g)].map(m => [m[1], m[2]])
    expect(steps).toEqual([
      ["step step-success text-start", "Plan it"],
      ["step step-error text-start", "Build it"],
      ["step step-neutral text-start", "Ask Alex"],
      ["step step-neutral text-start", "Nudge"],
    ])
  })

  it("shows a Node still waiting as waiting while the Run goes", () => {
    const live = overlayOf("r1", [ev({ kind: "node.started", nodeId: "ask" }), ev({ kind: "node.waiting", nodeId: "ask", until: "2026-12-18T00:00:00.000Z" })])
    expect(renderToStaticMarkup(<RunPanel overlay={live} labelOf={id => id} now={0} />)).toContain('<li class="step step-warning text-start"')
  })

  it("scrolls only the steps, so the header and stats stay in view", () => {
    const scroller = html.match(/<div class="[^"]*overflow-y-auto[^"]*"[^>]*>(.*?)<\/div>/)?.[1] ?? ""
    expect(scroller).toMatch(/^<ul class="steps/)
    expect(html.split(scroller)[0]).toContain("stat-title")
    expect(html.split(scroller)[0]).toContain("Hide the Run")
  })

  it("shows the Run's status, cost and duration", () => {
    expect(html).toContain("failed")
    expect(html).toContain("$1.73")
    expect(html).toContain("2m 5s")
  })
})

describe("RunPanel on the Runs page", () => {
  const html = renderToStaticMarkup(<RunPanel overlay={overlay} labelOf={id => labels[id as keyof typeof labels] ?? id} now={0} subject="FL0-35 Live run overlay" picked="build" onPick={() => {}} />)

  it("shows what the Run is about in place of its id", () => {
    expect(html).toMatch(/<h2[^>]*>FL0-35 Live run overlay<\/h2>/)
    expect(html).not.toContain("<code")
  })

  it("makes each row a button, and marks the picked Node's", () => {
    const rows = [...html.matchAll(/<li class="step[^"]*"[^>]*><button[^>]*aria-pressed="(true|false)"[^>]*>([^<]*)/g)].map(m => [m[2], m[1]])
    expect(rows).toEqual([["Plan it", "false"], ["Build it", "true"], ["Ask Alex", "false"], ["Nudge", "false"]])
  })
})

describe("RunPanel's spend against its limit", () => {
  const live = overlayOf("r1", [ev({ kind: "run.started" }), ev({ kind: "node.started", nodeId: "plan" })])
  const at = new Date(2026, 11, 20, 21, 14).toISOString()
  const own = { runId: "r1", spentUsd: 11.2, budget: { usd: 13, flowUsd: 13 }, nodes: {} }
  const raised = { ...own, budget: { usd: 25, flowUsd: 13, by: "sam", at } }
  const panel = (o: typeof overlay, limits: typeof own) => renderToStaticMarkup(<RunPanel overlay={o} labelOf={id => id} now={0} limits={limits} />)

  it("shows what is spent of the limit in force, with no badge, mark or who when the Flow's own holds", () => {
    const html = panel(live, own)
    expect(html).toMatch(/Spent.*\$11\.20.*of \$13/)
    expect(html).not.toContain("this Run")
    expect(html).not.toContain("Flow&#x27;s own")
    expect(html).not.toContain("Raised")
  })

  it("shows the badge, the Flow's mark and who raised it when the limit was changed for this Run", () => {
    const html = panel(live, raised)
    expect(html).toMatch(/Spent.*\$11\.20.*of \$25/)
    const header = html.match(/<div data-spend-header[^>]*>(.*?)<\/div>/)?.[1] ?? ""
    expect(header).toMatch(/of \$25<\/span><\/span><span class="badge[^"]*">this Run<\/span>/)
    expect(html.match(/<p[^>]*>[^<]*Raised[^<]*<\/p>/)?.[0]).not.toContain("badge")
    expect(html).toContain("Flow&#x27;s own $13")
    expect(html).toContain("Raised to $25 by sam at 21:14")
  })

  it("shows no badge, mark or who once the limit was set back to the Flow's own", () => {
    const html = panel(live, { ...raised, budget: { ...raised.budget, usd: 13 } })
    expect(html).not.toContain("this Run")
    expect(html).not.toContain("Raised")
    expect(html).not.toContain("Flow&#x27;s own")
  })

  it("says lowered when the limit went below the Flow's", () => {
    expect(panel(live, { ...raised, budget: { ...raised.budget, usd: 12 } })).toContain("Lowered to $12 by sam at 21:14")
  })

  it("offers Limit while the Run goes, and not once it has finished", () => {
    expect(panel(live, own)).toContain('aria-label="Limit"')
    expect(panel(overlay, own)).not.toContain('aria-label="Limit"')
    expect(panel(overlay, own)).toMatch(/Spent/)
  })
})
