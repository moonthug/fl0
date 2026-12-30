import { describe, expect, it } from "vitest"
import { finishedRuns, formatCost, HISTORY_RUNS, OUTCOME_COLOR, outcomeColor, OUTCOMES, runPoint } from "./runHistory.ts"
import type { RunEventView, RunSummary } from "./runLog.ts"

const run = (id: string, over: Partial<RunSummary> = {}): RunSummary => ({
  id, flowId: "f", flowVersion: 1, status: "succeeded", startedAt: "2026-12-17T09:00:00Z", finishedAt: "2026-12-17T09:03:12Z", ...over,
})

describe("finishedRuns", () => {
  it("keeps the Flow's ended Runs, oldest first", () => {
    const runs = [
      run("new", { startedAt: "2026-12-17T11:00:00Z", finishedAt: "2026-12-17T11:01:00Z" }),
      run("other", { flowId: "g" }),
      run("old"),
      run("going", { status: "running", finishedAt: undefined }),
      run("asked", { status: "waiting", finishedAt: undefined }),
      run("endless", { status: "failed", finishedAt: undefined }),
    ]

    expect(finishedRuns(runs, "f").map(r => r.id)).toEqual(["old", "new"])
  })

  it("keeps only the newest when there are more than the chart holds", () => {
    const runs = Array.from({ length: HISTORY_RUNS + 5 }, (_, i) => {
      const at = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()

      return run(`r${i}`, { startedAt: at, finishedAt: at })
    })
    const kept = finishedRuns(runs, "f")

    expect(kept).toHaveLength(HISTORY_RUNS)
    expect(kept[0]!.id).toBe("r5")
    expect(kept.at(-1)!.id).toBe(`r${HISTORY_RUNS + 4}`)
  })
})

describe("runPoint", () => {
  const stamp = (seq: number) => ({ runId: "r1", seq, at: "2026-12-17T09:00:00Z" })

  it("adds up what every attempt cost and times the Run from start to finish", () => {
    const events: RunEventView[] = [
      { ...stamp(1), kind: "node.retrying", nodeId: "a", reason: "flaky", costUsd: 0.1 },
      { ...stamp(2), kind: "node.finished", nodeId: "a", costUsd: 0.25 },
      { ...stamp(3), kind: "node.failed", nodeId: "b", reason: "no", costUsd: 0.07 },
      { ...stamp(4), kind: "node.failed", nodeId: "c", reason: "no" },
    ]
    const point = runPoint(run("r1", { status: "failed", subject: "FL0-90 Cost history" }), events)

    expect(point).toEqual({ id: "r1", subject: "FL0-90 Cost history", status: "failed", startedAt: "2026-12-17T09:00:00Z", durationMs: 192_000, costUsd: expect.closeTo(0.42) })
  })

  it("costs nothing when no node spent anything", () => {
    expect(runPoint(run("r1"), []).costUsd).toBe(0)
  })
})

describe("outcomeColor", () => {
  it("gives each way a Run ends a colour of its own", () => {
    expect(new Set(OUTCOMES.map(outcomeColor)).size).toBe(4)
  })

  it("falls back to the stopped colour for a status it doesn't know", () => {
    expect(outcomeColor("vanished")).toBe(OUTCOME_COLOR.stopped)
  })
})

describe("formatCost", () => {
  it("shows dollars and cents", () => {
    expect(formatCost(0.416)).toBe("$0.42")
    expect(formatCost(0)).toBe("$0.00")
    expect(formatCost(12)).toBe("$12.00")
  })
})
