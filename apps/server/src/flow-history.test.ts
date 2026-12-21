import type { FlowVersionSummary, RunSummary } from "@fl0/db"
import { describe, expect, it } from "vitest"
import { formatHistory, historyOf, versionRanges } from "./flow-history.ts"

const now = new Date("2026-12-20T12:00:00.000Z")
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString()

const version = (v: number, hash: string, more: Partial<FlowVersionSummary> = {}): FlowVersionSummary => ({
  version: v, hash, savedAt: hoursAgo(72), source: "canvas", by: "dev", note: null, parentId: null, parentVersion: null, parentHash: null, commit: null, ...more,
})

let runId = 0
const runOf = (flowVersion: number, status: RunSummary["status"], flowHash?: string): RunSummary => ({
  id: `run-${++runId}`, flowId: "bug-fix", flowVersion, ...(flowHash && { flowHash }), status, startedAt: hoursAgo(1),
})
const many = (n: number, v: number, status: RunSummary["status"], hash?: string) => Array.from({ length: n }, () => runOf(v, status, hash))

// Newest first, as FlowVersions.list gives them; v15 holds two graphs, v16 is v15's first graph again.
const versions = [
  version(18, "4e1c0a000000", { savedAt: hoursAgo(2), parentVersion: 17, note: "Review loop gives up after 3 rounds" }),
  version(17, "a1f93b000000", { savedAt: hoursAgo(26), source: "git", by: null, commit: "a1b2c3d4e5f6a7b8", parentVersion: 16, note: "Triage asks for repro steps (#41)" }),
  version(16, "77d2e0000000", { savedAt: hoursAgo(50), parentVersion: 15, note: "(layout only)" }),
  version(15, "77d2e0000000", { source: "file", by: null }),
  version(15, "0b9c1f000000", { source: "file", by: null }),
]

const lines = (runs: RunSummary[], all = false) => formatHistory("bug-fix", historyOf(versions, runs), { all, now })

describe("fl0 flows history", () => {
  it("prints one row per version, newest first, with its first hash, parent, source, age and who", () => {
    const out = lines([])

    expect(out[0]).toMatch(/^ver +hash +from +source +when +by +runs +✓ +note$/)
    expect(out.slice(1).map(l => l.split(/ {2,}/).slice(0, 6))).toEqual([
      ["v18", "4e1c0a", "v17", "canvas", "2h ago", "dev"],
      ["v17", "a1f93b", "v16", "git", "1d ago", "a1b2c3d (#41)"],
      ["v16", "77d2e0", "v15", "canvas", "2d ago", "dev"],
      ["v15", "77d2e0", "—", "file", "3d ago", "—"],
    ])
  })

  it("names the other Flow a copy came from", () => {
    const out = formatHistory("bug-fix-strict", historyOf([version(1, "4e1c0a000000", { source: "restore", parentId: "bug-fix", parentVersion: 2 })], []), { now })

    expect(out[1]!.split(/ {2,}/).slice(0, 4)).toEqual(["v1", "4e1c0a", "bug-fix v2", "restore"])
  })

  it("marks a version whose graph equals an earlier one's, and one with two graphs", () => {
    const out = lines([])

    expect(out[3]).toMatch(/ ≡ v15 \(layout only\)$/)
    expect(out[4]).toMatch(/ ⚠ 2 graphs: 77d2e0, 0b9c1f$/)
  })

  it("counts Runs per version, by hash before version, with k/n below 5 Runs and a share from 5", () => {
    // Two Runs say v17 but name v18's graph, so they count for v18.
    const runs = [...many(7, 17, "succeeded"), ...many(2, 17, "failed"), ...many(2, 17, "succeeded", "4e1c0a000000"), runOf(16, "failed"), runOf(16, "succeeded"), runOf(16, "running")]
    const { rows } = historyOf(versions, runs)

    expect(rows.map(r => [r.version, r.runs, r.succeeded])).toEqual([[18, 2, 2], [17, 9, 7], [16, 3, 1], [15, 0, 0]])
    const out = lines(runs)
    expect(out[1]).toMatch(/ 2 +2\/2 /)
    expect(out[2]).toMatch(/ 9 +78% /)
    expect(out[4]).toMatch(/ 0 +— /)
  })

  it("warns about Runs on versions with no stored graph, naming them as ranges", () => {
    const runs = [...many(50, 1, "succeeded"), ...many(2, 2, "failed"), runOf(3, "failed"), runOf(5, "failed"), runOf(15, "succeeded")]

    expect(lines(runs).at(-1)).toBe("⚠ 54 Runs on v1–v3, v5 have no stored graph: fl0 flows history bug-fix --from-git")
    expect(lines([]).at(-1)).not.toMatch(/no stored graph/)
  })

  it("shows the 10 newest versions unless --all", () => {
    const long = Array.from({ length: 23 }, (_, i) => version(23 - i, `${String(i).padStart(6, "0")}aaaaaa`))
    const history = historyOf(long, [])

    expect(formatHistory("bug-fix", history, { now })).toHaveLength(12)
    expect(formatHistory("bug-fix", history, { now }).at(-1)).toBe("… 13 more (--all)")
    expect(formatHistory("bug-fix", history, { all: true, now })).toHaveLength(24)
  })
})

describe("versionRanges", () => {
  it("joins consecutive versions with a dash and gaps with commas", () => {
    expect(versionRanges([3, 1, 2, 7, 5, 6, 9])).toBe("v1–v3, v5–v7, v9")
  })
})
