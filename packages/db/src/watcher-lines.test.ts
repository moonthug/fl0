import { expect, it } from "vitest"
import { openDb } from "./client.ts"
import { WatcherLines } from "./watcher-lines.ts"

it("lists the watcher's lines newest first, filtered and paged by time", () => {
  const lines = new WatcherLines(openDb(":memory:"))
  lines.append({ at: 1000, level: "info", kind: "start", message: "watching 2 Flows" })
  lines.append({ at: 2000, level: "warn", kind: "queue-skip", flowId: "ticket-to-pr", trigger: "tracker", ticket: "PROJ-44", message: "queue skipped PROJ-44: blocked by PROJ-48 (open)" })
  lines.append({ at: 3000, level: "error", kind: "start-failed", flowId: "bug-fix", message: "could not start a run: no worktree" })

  expect(lines.list({}).map(l => l.at)).toEqual([3000, 2000, 1000])
  expect(lines.list({ flowId: "ticket-to-pr" }).map(l => l.ticket)).toEqual(["PROJ-44"])
  expect(lines.list({ levels: ["warn", "error"] }).map(l => l.at)).toEqual([3000, 2000])
  expect(lines.list({ before: 3000, limit: 1 }).map(l => l.at)).toEqual([2000])
  expect(lines.list({ after: 1000 }).map(l => l.at)).toEqual([3000, 2000])
})

it("appends a line with a reason once per Flow, ticket and reason", () => {
  const lines = new WatcherLines(openDb(":memory:"))
  const skip = { level: "warn" as const, kind: "queue-skip" as const, flowId: "ticket-to-pr", ticket: "PROJ-44", reason: "blocked:PROJ-48", message: "queue skipped PROJ-44" }

  expect(lines.append({ ...skip, at: 1 })).toBe(true)
  expect(lines.append({ ...skip, at: 2 })).toBe(false)
  expect(lines.append({ ...skip, at: 3, reason: "label:on-hold" })).toBe(true)
  expect(lines.list({})).toHaveLength(2)
})
