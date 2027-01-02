import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import type { Step } from "../lib/childRuns.ts"
import type { ChildRunView } from "../lib/useChildRun.ts"
import { NodeRow } from "./LogRows.tsx"
import { SubflowNote } from "./SubflowNote.tsx"

const views = vi.hoisted(() => ({} as Record<string, ChildRunView & { inner?: string }>))
const followed = vi.hoisted(() => [] as string[])
// The children read as ended: once over HTTP, with no socket.
const endedReads = vi.hoisted(() => [] as string[])
vi.mock("../lib/useChildRun.ts", () => ({
  useChildRun: (id: string, on: boolean, ended = false) => { if (on) followed.push(id); if (on && ended) endedReads.push(id); return views[id] },
  innerChild: (v: { inner?: string }) => v.inner,
}))

const NOW = Date.parse("2027-01-01T10:10:00Z")
vi.useFakeTimers({ now: NOW, toFake: ["Date"] })
const step = (nodeId: string, state: Step["state"], extra: Partial<Step> = {}): Step => ({ nodeId, label: nodeId, type: "script", state, visits: 1, lines: [], recent: [], startedAt: "2027-01-01T10:09:00Z", ...extra })
const view = (steps: Step[], status = "running", inner?: string) => ({ events: [], status, steps, replayed: true, ...(inner && { inner }) })
const kid = (runId: string, status: "running" | "succeeded" | "failed", index = 0, total = 1) => ({ index, total, runId, status })
const note = (children: ReturnType<typeof kid>[], on = false, live = true) => renderToStaticMarkup(
  <NodeRow runId="p" picked={false} node={{ nodeId: "b", label: "Build and test", type: "subflow", state: "running", costUsd: 0, attempts: 1 }} says={<SubflowNote children={children} live={live} on={on} fallback="the reason" />} />,
)
// What is seen, leaving out text only a screen reader reads.
const seen = (html: string) => text(html.replace(/<span class="sr-only">[^<]*<\/span>/g, ""))
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
// What a screen reader reads: all but what is aria-hidden and the icons.
const heard = (html: string) => text(html.replace(/<span[^>]*aria-hidden="true"[^>]*>[^<]*<\/span>/g, "").replace(/<svg[\s\S]*?<\/svg>/g, "")).replace(/ ,/g, ",")

it("names the child's running Node, its newest line and how long ago, with no live region on the ticking text", () => {
  views.c = view([step("prep", "finished"), step("Build", "running", { lines: ["Edit src/export/csv.ts"], lastLineAt: "2027-01-01T10:09:56Z" })])
  const html = note([kid("c", "running")])
  expect(seen(html)).toContain("Build Edit src/export/csv.ts 4s")
  // What a screen reader reads: the Node and its line as text, without the ticking clock, and no name on a generic span.
  const read = heard(html)
  expect(read).toContain("Build is running: Edit src/export/csv.ts, less than a minute ago")
  expect(read).not.toContain("4s")
  expect(html).not.toMatch(/data-live-line[^>]*aria-label/)
  expect(html).not.toContain("aria-live")
})

it("names the Node alone before its first line", () => {
  views.c = view([step("Build", "running", { startedAt: "2027-01-01T10:09:58Z" })])
  expect(text(note([kid("c", "running")]))).toContain("Build")
})

it("says a quiet step has had no output, and when it stops", () => {
  views.c = view([step("Test", "running", { startedAt: "2027-01-01T10:01:10Z", limitSec: 1800 })])
  const html = note([kid("c", "running")])
  expect(seen(html)).toContain("No output for 8m 50s · stops at 30m")
  // Read out too, not only seen, in words that change no more than once a minute.
  expect(heard(html)).toContain("Test is running, No output for 8m 50s · stops at 30m")
})

it("reads a line older than half a minute out as the quiet text, where the clock shows it", () => {
  views.c = view([step("Build", "running", { lines: ["tsc"], lastLineAt: "2027-01-01T10:07:20Z" })])
  const html = note([kid("c", "running")])
  expect(seen(html)).toContain("No output for 2m 40s")
  expect(heard(html)).toContain("Build is running: tsc, No output for 2m 40s")
})

it("follows a Subflow inside a Subflow to the Node doing the work", () => {
  views.outer = view([step("fix", "running", { label: "Fix lint", type: "subflow" })], "running", "inner")
  views.inner = view([step("build", "running", { label: "Build", lines: ["tsc"], lastLineAt: "2027-01-01T10:09:59Z" })])
  expect(seen(note([kid("outer", "running")]))).toContain("Fix lint › Build tsc")
})

it("says the child waits on a person, in the warning colour, linking to its question", () => {
  views.w = view([step("Ask", "waiting")], "waiting")
  const html = note([kid("w", "running")])
  expect(html).toMatch(/<a class="link truncate text-warning" href="[^"]*w[^"]*node=Ask/)
  expect(text(html)).toContain("Ask is waiting on you")
  // The link sits beside the row's button, not in it, so Tab reaches it and it isn't read as part of the button.
  const button = /<button[^>]*>([\s\S]*?)<\/button>/.exec(html)![1]!
  expect(button).not.toContain("<a ")
  expect(html).not.toMatch(/<a [^>]*tabindex="-1"/)
})

it("names a failed child's step in the error colour on a live parent Run, with its row closed", () => {
  followed.length = 0
  views.lf = view([step("Build", "finished"), step("Typecheck", "failed", { reason: "exit 1" })], "failed")
  expect(note([kid("lf", "failed")], false, true)).toMatch(/text-error[^>]*title="Typecheck failed: exit 1"/)
  expect(followed).toEqual(["lf"])
})

it("names the step that failed in the error colour, and says nothing after a success", () => {
  views.f = view([step("Build", "finished"), step("Typecheck", "failed", { reason: "exit 1" })], "failed")
  expect(note([kid("f", "failed")], true, false)).toMatch(/text-error[^>]*title="Typecheck failed: exit 1"/)
  views.s = view([step("Build", "finished")], "succeeded")
  expect(text(note([kid("s", "succeeded")], true, false))).toBe("Build and test")
})

it("counts several children, and on a finished Run reads a failed child once, with no socket, to name its step while the row is closed", () => {
  followed.length = 0
  endedReads.length = 0
  expect(text(note([kid("a", "succeeded", 0, 5), kid("b", "failed", 1, 5), kid("c", "running", 2, 5), kid("d", "running", 3, 5)]))).toContain("2 of 5 · 2 running · 1 queued")
  expect(followed).toEqual([])

  views.f = view([step("prep", "finished"), step("Lint", "failed", { reason: "exit 1" })], "failed")
  const html = note([kid("f", "failed")], false, false)
  expect(html).toMatch(/class="[^"]*text-error[^"]*"[^>]*title="Lint failed: exit 1"/)
  expect(text(html)).not.toContain("the reason")
  expect(endedReads).toEqual(["f"])
  // A child still marked running on a finished Run is followed only once its row opens.
  followed.length = 0
  note([kid("s", "running")], false, false)
  expect(followed).toEqual([])
})

it("names a running child's Node on the Runs list's line", async () => {
  const { RunningNode } = await import("./SubflowNote.tsx")
  views.r = view([step("Build", "running", { lines: ["x"], lastLineAt: "2027-01-01T10:09:59Z" })])
  expect(text(renderToStaticMarkup(<RunningNode runId="r" fallback="running" />))).toBe("Build")
  views.r = view([])
  expect(text(renderToStaticMarkup(<RunningNode runId="r" fallback="running" />))).toBe("running")
})
