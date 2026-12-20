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

it("searches message, ticket, Flow and trigger in the query, so paging reaches old matches", () => {
  const lines = new WatcherLines(openDb(":memory:"))
  lines.append({ at: 1, level: "warn", kind: "queue-skip", flowId: "ticket-to-pr", trigger: "tracker", ticket: "PROJ-44", runId: "r1", message: "queue skipped PROJ-44: 100% blocked" })
  for (let i = 2; i < 700; i++) lines.append({ at: i, level: "info", kind: "watching", flowId: "bug-fix", message: `watching ${i}` })

  expect(lines.list({ q: "proj-44", limit: 5 }).map(l => l.at)).toEqual([1])
  expect(lines.list({ q: "TRACKER" }).map(l => l.at)).toEqual([1])
  expect(lines.list({ q: "100%" }).map(l => l.at)).toEqual([1])
  expect(lines.list({ q: "10_%" })).toEqual([])
  expect(lines.list({ runId: "r1", limit: 5 }).map(l => l.at)).toEqual([1])
})

it("lists the lines kept after an id, for a follower, and tells the last id", () => {
  const lines = new WatcherLines(openDb(":memory:"))
  expect(lines.lastId()).toBe(0)
  lines.append({ at: 1, level: "info", kind: "start", message: "one" })
  const last = lines.lastId()
  lines.append({ at: 2, level: "info", kind: "stop", message: "two" })

  expect(lines.list({ afterId: last }).map(l => l.message)).toEqual(["two"])
})

it("gives the oldest lines after an id first, so a follower that hits the limit misses none", () => {
  const lines = new WatcherLines(openDb(":memory:"))
  for (let i = 0; i < 5; i++) lines.append({ at: 100 - i, level: "info", kind: "watching", message: `m${i}` })

  expect(lines.list({ afterId: 0, limit: 2 }).map(l => l.message)).toEqual(["m0", "m1"])
})

it("keeps a line with a reason once even when it has no ticket, per Flow and trigger", () => {
  const lines = new WatcherLines(openDb(":memory:"))
  const failed = { at: 1, level: "warn" as const, kind: "poll-failed" as const, flowId: "ticket-to-pr", trigger: "tracker", reason: "poll:502", message: "failed to poll" }

  expect(lines.append(failed)).toBe(true)
  expect(lines.append({ ...failed, at: 2 })).toBe(false)
  expect(lines.append({ ...failed, at: 3, trigger: "reviews" })).toBe(true)
  expect(lines.append({ ...failed, at: 4, flowId: undefined, trigger: undefined })).toBe(true)
  expect(lines.append({ ...failed, at: 5, flowId: undefined, trigger: undefined })).toBe(false)
  expect(lines.list({})).toHaveLength(3)
})
