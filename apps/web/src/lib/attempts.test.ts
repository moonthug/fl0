import { describe, expect, it } from "vitest"
import { asTranscript, diffSummary, filterCounts, filterRows, firstErrorIndex, firstPart, foldRows, footerStats, lineDiff, matchesSchema, processRows, refSource, retryText, sinceStart, type Attempt, type AttemptLogEntry } from "./attempts.ts"

const start = "2026-12-20T08:00:00.000Z"
const at = (sec: number) => new Date(Date.parse(start) + sec * 1000).toISOString()
const attempt = (outcome: Attempt["outcome"], entries: AttemptLogEntry[] = []): Attempt => ({ attempt: 1, startedAt: start, endedAt: at(122), log: { entries }, outcome })

const log: AttemptLogEntry[] = [
  { kind: "text", text: "I'll check the back-off", at: at(0) },
  { kind: "tool", id: "a", tool: "Bash", input: "git diff", at: at(2.1) },
  { kind: "tool-result", id: "a", text: Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n"), at: at(2.5), durationMs: 400 },
  ...["a.ts", "b.ts", "c.ts"].flatMap((file, i): AttemptLogEntry[] => [
    { kind: "tool", id: `r${i}`, tool: "Read", input: file, at: at(10 + i) },
    { kind: "tool-result", id: `r${i}`, text: "contents", at: at(10 + i), durationMs: 10 },
  ]),
  { kind: "tool", id: "b", tool: "Bash", input: "pnpm vitest", at: at(33) },
  { kind: "tool-result", id: "b", text: "blocked: not in this Node's tools", error: true, at: at(33) },
  { kind: "output", stream: "stderr", text: "warn: slow", at: at(40) },
  { kind: "text", text: "Not approved", at: at(118) },
]

describe("firstPart", () => {
  it("opens Process for a Node that failed or is still going, Output for one that finished", () => {
    for (const kind of ["failed", "running", "retrying", "waiting"] as const) expect(firstPart(attempt({ kind }))).toBe("process")
    expect(firstPart(attempt({ kind: "finished" }))).toBe("output")
  })
})

describe("the Process rows", () => {
  const rows = processRows(log)

  it("pairs each tool call with its result", () => {
    expect(rows).toHaveLength(8)
    const bash = rows[1]!
    expect(bash.kind === "tool" && bash.result?.durationMs).toBe(400)
  })

  it("counts and filters by kind, and searches", () => {
    expect(filterCounts(rows)).toEqual({ all: 8, said: 2, tools: 5, errors: 1, stderr: 1 })
    expect(filterRows(rows, "tools", "")).toHaveLength(5)
    expect(filterRows(rows, "errors", "").map(r => r.kind === "tool" && r.call.input)).toEqual(["pnpm vitest"])
    expect(filterRows(rows, "stderr", "")).toHaveLength(1)
    expect(filterRows(rows, "all", "BACK-OFF")).toHaveLength(1)
    // A search finds a tool by what it gave back too.
    expect(filterRows(rows, "all", "line 39")).toHaveLength(1)
  })

  it("folds a tool result over 12 lines to its first and last lines", () => {
    const shown = foldRows(rows)
    const bash = shown[1]!
    expect(bash.kind === "tool" && bash.fold).toEqual({ head: ["line 1", "line 2", "line 3", "line 4"], tail: ["line 39", "line 40"], hidden: 34 })
    const short = shown.find(r => r.kind === "tool" && r.call.input === "pnpm vitest")!
    expect(short.kind === "tool" && short.fold).toBeUndefined()
  })

  it("folds a run of reads to one line", () => {
    const shown = foldRows(rows)
    expect(shown).toHaveLength(6)
    const reads = shown[2]!
    expect(reads.kind).toBe("reads")
    expect(reads.kind === "reads" && reads.rows.map(r => r.call.input)).toEqual(["a.ts", "b.ts", "c.ts"])
  })

  it("finds the first error", () => {
    expect(firstErrorIndex(rows)).toBe(5)
    expect(firstErrorIndex(rows.slice(0, 2))).toBe(-1)
  })

  it("copies as a transcript, each line with its time since the attempt started", () => {
    const text = asTranscript(rows, start)
    expect(text).toContain("+0.0s  said: I'll check the back-off")
    expect(text).toContain("+2.1s  Bash git diff (0.4s)\n  line 1\n")
    expect(text).toContain("+33s  Bash pnpm vitest (error)\n  blocked: not in this Node's tools")
    expect(text).toContain("+40s  stderr: warn: slow")
    expect(text).toContain("+1m 58s  said: Not approved")
  })
})

describe("sinceStart", () => {
  it("is tenths under 10s, seconds under a minute, then minutes and seconds", () => {
    expect(sinceStart(at(2.13), start)).toBe("+2.1s")
    expect(sinceStart(at(31), start)).toBe("+31s")
    expect(sinceStart(at(62), start)).toBe("+1m 02s")
  })
})

describe("footerStats", () => {
  it("gives tokens in and out, the cache rate, spend against budget and time", () => {
    const a = attempt({ kind: "failed", costUsd: 0.77, tokens: { input: 13_000, output: 1_900, cacheRead: 35_200, cacheWrite: 0 } })
    expect(footerStats(a, 1)).toEqual({ tokensIn: "48.2k", tokensOut: "1.9k", cacheRate: "73%", spend: "$0.77 of $1.00", elapsed: "2m 02s" })
    expect(footerStats(attempt({ kind: "finished", costUsd: 0 }))).toEqual({ spend: "$0.00", elapsed: "2m 02s" })
  })
})

describe("matchesSchema", () => {
  const schema = { type: "object", required: ["approved"], properties: { approved: { type: "boolean" }, findings: { type: "array", items: { type: "string" } } } }
  it("checks types, required keys and items", () => {
    expect(matchesSchema({ approved: true, findings: ["a"] }, schema)).toBe(true)
    expect(matchesSchema({ findings: [] }, schema)).toBe(false)
    expect(matchesSchema({ approved: "yes" }, schema)).toBe(false)
    expect(matchesSchema({ approved: false, findings: [1] }, schema)).toBe(false)
  })

  it("can't tell when the schema asks for more than it checks", () => {
    expect(matchesSchema("x", { type: "string", minLength: 5 })).toBeUndefined()
    // A failure it can see still settles it.
    expect(matchesSchema(1, { type: "string", minLength: 5 })).toBe(false)
    expect(matchesSchema({ a: 1 }, { type: "object", description: "d", properties: { a: { type: "integer", title: "t" } } })).toBe(true)
  })
})

describe("retryText", () => {
  it("says how often and how long it waits", () => {
    expect(retryText({ maxAttempts: 3, intervalSec: 5, backoffRate: 2, maxDelaySec: 60, on: ["agent:error_during_execution"] })).toBe("up to 3 attempts, waiting 5s ×2 (at most 60s), on agent:error_during_execution")
    expect(retryText(undefined)).toBe("no retry")
  })
})

describe("lineDiff", () => {
  it("keeps an identical text the same", () => {
    expect(lineDiff("a\nb", "a\nb")).toEqual([{ kind: "same", text: "a" }, { kind: "same", text: "b" }])
  })

  it("marks an added line, a removed line and a changed line", () => {
    expect(lineDiff("a\nc", "a\nb\nc")).toEqual([{ kind: "same", text: "a" }, { kind: "added", text: "b" }, { kind: "same", text: "c" }])
    expect(lineDiff("a\nb\nc", "a\nc")).toEqual([{ kind: "same", text: "a" }, { kind: "removed", text: "b" }, { kind: "same", text: "c" }])
    expect(lineDiff("a\nb\nc", "a\nB\nc")).toEqual([{ kind: "same", text: "a" }, { kind: "removed", text: "b" }, { kind: "added", text: "B" }, { kind: "same", text: "c" }])
  })

  it("treats an empty text as no lines", () => {
    expect(lineDiff("", "a")).toEqual([{ kind: "added", text: "a" }])
  })
})

describe("diffSummary", () => {
  it("counts a removed run followed by an added run as changed lines, the rest as added or removed", () => {
    expect(diffSummary(lineDiff("a\nb\nc", "a\nB\nX\nc\nd"))).toEqual({ added: 2, removed: 0, changed: 1 })
    expect(diffSummary(lineDiff("a\nb\nc", "c"))).toEqual({ added: 0, removed: 2, changed: 0 })
    expect(diffSummary(lineDiff("a", "a"))).toEqual({ added: 0, removed: 0, changed: 0 })
  })
})

describe("refSource", () => {
  it("names the Node a nodes.* ref reads", () => {
    expect(refSource("nodes.x.output.plan", "the plan")).toEqual({ kind: "node", nodeId: "x" })
  })

  it("links a trigger.* value that is a URL, else the field's trigger URL", () => {
    expect(refSource("trigger.pr.url", "https://github.com/o/r/pull/7")).toEqual({ kind: "trigger", href: "https://github.com/o/r/pull/7" })
    const refs = [{ ref: "trigger.key", value: "PROJ-1" }, { ref: "trigger.url", value: "https://x.test/PROJ-1" }]
    expect(refSource("trigger.key", "PROJ-1", refs)).toEqual({ kind: "trigger", href: "https://x.test/PROJ-1" })
    expect(refSource("trigger.key", "PROJ-1")).toEqual({ kind: "trigger" })
    expect(refSource("item", "x")).toEqual({ kind: "other" })
  })

  it("links a trigger.* value by the Run's trigger payload: the ref's sibling url, then a top-level url, before the field's refs", () => {
    const trigger = { issue: { key: "PROJ-1", url: "https://tracker.test/PROJ-1" }, url: "https://top.test" }
    expect(refSource("trigger.issue.key", "PROJ-1", [], trigger)).toEqual({ kind: "trigger", href: "https://tracker.test/PROJ-1" })
    expect(refSource("trigger.repo", "o/r", [{ ref: "trigger.url", value: "https://field.test" }], trigger)).toEqual({ kind: "trigger", href: "https://top.test" })
    expect(refSource("trigger.issue.key", "PROJ-1", [{ ref: "trigger.url", value: "https://field.test" }], { issue: { key: "PROJ-1" } })).toEqual({ kind: "trigger", href: "https://field.test" })
  })
})

describe("processRows with child Runs", () => {
  it("draws each child Run as one row, its latest status, never a blank one", () => {
    const at = "2027-01-01T10:00:00Z"
    const rows = processRows([
      { at, kind: "child", index: 0, total: 2, runId: "c0", status: "running" },
      { at, kind: "child", index: 1, total: 2, runId: "c1", status: "running" },
      { at, kind: "child", index: 0, total: 2, runId: "c0", status: "failed" },
    ])
    expect(rows.map(r => r.kind === "child" && [r.entry.runId, r.entry.status])).toEqual([["c0", "failed"], ["c1", "running"]])
    expect(asTranscript(rows, at)).toContain("item 1 of 2 failed")
  })
})
