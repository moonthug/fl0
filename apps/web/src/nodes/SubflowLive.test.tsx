import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import type { Step } from "../lib/childRuns.ts"
import { SubflowLive } from "./SubflowLive.tsx"

const views = vi.hoisted(() => ({} as Record<string, unknown>))
vi.mock("../lib/useChildRun.ts", () => ({ useChildRun: (id: string) => views[id], innerChild: () => undefined }))
vi.useFakeTimers({ now: Date.parse("2027-01-01T10:10:00Z"), toFake: ["Date"] })

const step = (nodeId: string, state: Step["state"], extra: Partial<Step> = {}): Step => ({ nodeId, label: nodeId, type: "script", state, visits: 1, lines: [], startedAt: "2027-01-01T10:09:00Z", ...extra })
const parts = (html: string) => [...html.matchAll(/rounded-xs (bg-[\w/-]+)/g)].map(m => m[1])
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()

it("names the running step and its time in place of 1/1, with a part per step, and its three newest lines on hover", () => {
  views.c = { events: [], status: "running", replayed: true, steps: [step("Prepare", "finished"), step("Build", "running", { lines: ["a", "b", "c", "d"], lastLineAt: "2027-01-01T10:09:59Z" }), step("Test", "next")] }
  const html = renderToStaticMarkup(<SubflowLive progress={{ done: 0, total: 1, failed: 0, children: [{ index: 0, runId: "c", status: "running" }] }} />)
  expect(text(html)).toMatch(/^Build · 1m 0s/)
  expect(html).not.toContain("1/1")
  expect(parts(html)).toEqual(["bg-success", "bg-info", "bg-base-content/15"])
  expect([...html.matchAll(/data-newest-lines[^>]*>(.*?)<\/span><\/span>/g)][0]?.[1]).toBe('<span class="truncate">b</span><span class="truncate">c</span><span class="truncate">d')
})

it("says 2 of 5 with a part per child Run", () => {
  const html = renderToStaticMarkup(<SubflowLive progress={{ done: 2, total: 5, failed: 1, children: [{ index: 0, runId: "a", status: "succeeded" }, { index: 1, runId: "b", status: "failed" }, { index: 2, runId: "c", status: "running" }] }} />)
  expect(text(html)).toBe("2 of 5")
  expect(parts(html)).toEqual(["bg-success", "bg-error", "bg-info", "bg-base-content/15", "bg-base-content/15"])
})
