import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import type { Step } from "../lib/childRuns.ts"
import { SubflowLive } from "./SubflowLive.tsx"

const views = vi.hoisted(() => ({} as Record<string, unknown>))
vi.mock("../lib/useChildRun.ts", () => ({ useChildRun: (id: string) => views[id], innerChild: () => undefined }))
vi.useFakeTimers({ now: Date.parse("2027-01-01T10:10:00Z"), toFake: ["Date"] })

const step = (nodeId: string, state: Step["state"], extra: Partial<Step> = {}): Step => ({ nodeId, label: nodeId, type: "script", state, visits: 1, lines: [], recent: [], startedAt: "2027-01-01T10:09:00Z", ...extra })
const parts = (html: string) => [...html.matchAll(/data-part="(\w+)"/g)].map(m => m[1])
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
// The card's second line is handed to the Node's text column; the bar and peek sit on the card itself.
const draw = (progress: Parameters<typeof SubflowLive>[0]["progress"]) => {
  let line = ""
  const card = renderToStaticMarkup(<SubflowLive progress={progress}>{l => { line = renderToStaticMarkup(<>{l}</>); return <i data-text /> }}</SubflowLive>)
  return { line, card }
}
const at = (s: number) => new Date(Date.parse("2027-01-01T10:10:00Z") - s * 1000).toISOString()

it("names the running step and its time in place of 1/1, with a bar along the Node's bottom, a part per step", () => {
  views.c = { events: [], status: "running", replayed: true, steps: [step("Prepare", "finished"), step("Build", "running", { type: "agent" }), step("Test", "next")] }
  const { line, card } = draw({ done: 0, total: 1, failed: 0, children: [{ index: 0, runId: "c", status: "running" }] })
  expect(text(line)).toBe("Build · 1m 0s")
  const bar = /<div data-bar[^>]*class="([^"]*)"/.exec(card)![1]!.split(" ")
  expect(bar).toEqual(expect.arrayContaining(["absolute", "left-7", "right-7", "bottom-2.5"]))
  expect(parts(card)).toEqual(["finished", "running", "next"])
})

it("peeks at the running step: its type, name, place among the steps, a link to its Run, and its three newest lines with icons and the newest one's age", () => {
  views.c = { events: [], status: "running", replayed: true, steps: [step("Prepare", "finished"), step("Build", "running", {
    type: "agent",
    recent: [{ kind: "tool", text: "Read src/orders/table.tsx", at: at(30) }, { kind: "tool", text: "Bash pnpm vitest run", at: at(20) }, { kind: "tool", text: "Edit src/export/csv.ts", at: at(4) }],
  }), step("Test", "next")] }
  const { card } = draw({ done: 0, total: 1, failed: 0, children: [{ index: 0, runId: "c", status: "running" }] })
  const peek = /<div data-peek[\s\S]*<\/div>/.exec(card)![0]
  expect(text(peek)).toMatch(/^Build step 2 of 3 Open its Run ↗/)
  expect(peek).toMatch(/<a [^>]*href="[^"]*c"/)
  expect(peek).not.toContain("pointer-events-none")
  const rows = [...peek.matchAll(/data-peek-line[^>]*>([\s\S]*?)<\/li>/g)].map(m => text(m[1]!))
  expect(rows).toEqual(["⚒︎ Read src/orders/table.tsx", "⚒︎ Bash pnpm vitest run", "⚒︎ Edit src/export/csv.ts 4s"])
})

it("says 2 of 5 with a part per child Run", () => {
  const { line, card } = draw({ done: 2, total: 5, failed: 1, children: [{ index: 0, runId: "a", status: "succeeded" }, { index: 1, runId: "b", status: "failed" }, { index: 2, runId: "c", status: "running" }] })
  expect(text(line)).toBe("2 of 5")
  expect(parts(card)).toEqual(["succeeded", "failed", "running", "queued", "queued"])
})

it("says a child waiting on a person is waiting, in the warning colour, linking to its question", () => {
  views.w = { events: [], status: "waiting", replayed: true, steps: [step("Prepare", "finished"), step("Ask", "waiting", { type: "human" })] }
  const { line } = draw({ done: 0, total: 1, failed: 0, children: [{ index: 0, runId: "w", status: "running" }] })
  expect(text(line)).toBe("Ask is waiting")
  expect(line).toMatch(/<a [^>]*class="[^"]*text-warning[^"]*"[^>]*href="[^"]*w[^"]*node=Ask"|<a [^>]*href="[^"]*w[^"]*node=Ask"[^>]*class="[^"]*text-warning/)
})
