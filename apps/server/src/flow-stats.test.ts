import { SqliteEventLog, openDb } from "@fl0/db"
import type { RunEvent } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { endingOf, flowStats, parseDays, readFlowStats, type FlowStats } from "./flow-stats.ts"
import type { FlowEntry } from "./flows.ts"
import type { RunStatsRow } from "@fl0/db"

const MIN = 60_000
const DAY = 24 * 60 * MIN
const NOW = Date.parse("2026-12-21T12:00:00.000Z")

const flowOf = (id: string, version: number, trigger: Record<string, unknown>): FlowEntry => ({
  id, file: `${id}.json`, ok: true,
  flow: Flow.parse({
    id, name: `Flow ${id}`, version, policy: { budgetUsd: 5 },
    nodes: [
      { type: "trigger", id: "start", label: "Go", x: 0, y: 0, ...trigger },
      { type: "script", id: "build", label: "Build", cmd: ["true"], x: 100, y: 0 },
      { type: "end", id: "done", label: "Done", x: 200, y: 0 },
    ],
    edges: [{ id: "start-build", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "build-done", from: { node: "build", port: "out" }, to: { node: "done", port: "in" } }],
  }),
})

const FLOWS = [
  flowOf("alpha", 2, { source: "cron", cron: "0 9 * * *" }),
  flowOf("beta", 2, { source: "manual" }),
  flowOf("empty", 1, { source: "manual" }),
]

// A Run as [minutes after its start, event less runId]; the log's clock stamps each.
type Step = [number, Record<string, unknown> & { kind: string }]

function fixture() {
  const db = openDb(":memory:")
  let clock = NOW
  const log = new SqliteEventLog(db, () => new Date(clock))
  const play = (runId: string, flowId: string, flowVersion: number, daysAgo: number, steps: Step[]) => {
    const start = NOW - daysAgo * DAY - 60 * MIN
    clock = start
    log.append({ kind: "run.started", runId, flowId, flowVersion, trigger: {} })
    for (const [min, event] of steps) {
      clock = start + min * MIN
      log.append({ ...event, runId } as RunEvent)
    }
  }
  const node = (min: number, took: number, costUsd: number, kind = "node.finished"): Step[] => [
    [min, { kind: "node.started", nodeId: "build" }],
    [min + took, kind === "node.failed" ? { kind, nodeId: "build", reason: "red", cause: "script", costUsd } : { kind, nodeId: "build", output: {}, costUsd }],
  ]
  // alpha: v1 and v2, every status but stuck and running.
  play("a1", "alpha", 1, 20, [...node(0, 10, 1), [10, { kind: "run.finished", status: "succeeded" }]])
  play("a2", "alpha", 2, 2, [
    ...node(0, 5, 1), [5, { kind: "edge.taken", edgeId: "build-fail", traversal: 1 }],
    ...node(5, 5, 0.5), [10, { kind: "edge.taken", edgeId: "build-fail", traversal: 2 }],
    ...node(10, 10, 0.5, "node.failed"), [20, { kind: "run.finished", status: "failed", reason: "run budget of $5 spent" }],
  ])
  play("a3", "alpha", 2, 1, [
    [0, { kind: "node.waiting", nodeId: "ask", until: "2030-01-01T00:00:00Z" }],
    [0, { kind: "run.waiting", nodeIds: ["ask"] }],
    // A channel that couldn't ask doesn't end the wait.
    [2, { kind: "channel.failed", nodeId: "ask", channel: "slack", reason: "down" }],
    [10, { kind: "node.answered", nodeId: "ask", answer: { text: "ok" } }],
    ...node(10, 11, 0.5), [21, { kind: "run.finished", status: "succeeded" }],
  ])
  // a4 still waits: a channel that couldn't ask leaves it waiting, not running.
  play("a4", "alpha", 2, 0, [
    [0, { kind: "node.waiting", nodeId: "ask", until: "2030-01-01T00:00:00Z" }], [0, { kind: "run.waiting", nodeIds: ["ask"] }],
    [1, { kind: "channel.failed", nodeId: "ask", channel: "slack", reason: "down" }],
  ])
  play("a5", "alpha", 2, 0, [...node(0, 5, 0.5), [5, { kind: "run.finished", status: "stopped", reason: "stopped by jdoe-login" }]])
  // beta: v1 only; a stuck Run, a running one, and a failed one outside 30 days.
  play("b1", "beta", 1, 3, [...node(0, 2, 0.25, "node.failed"), [2, { kind: "run.finished", status: "stuck", reason: "no edge out of build matched" }]])
  play("b2", "beta", 1, 40, [[1, { kind: "run.finished", status: "failed", reason: "build: exit 1 pushing as sam" }]])
  // b3 has spent on a failed attempt and is still going.
  play("b3", "beta", 2, 0, [
    [0, { kind: "node.started", nodeId: "build" }],
    [1, { kind: "node.retrying", nodeId: "build", attempt: 1, cause: "script", delaySec: 0, reason: "red", costUsd: 0.2 }],
    [1, { kind: "node.started", nodeId: "build" }],
  ])

  return log
}

const statsOf = (log: SqliteEventLog, days: 7 | 30 | "all", now = NOW) => {
  const { since, stats } = parseDays(String(days), new Date(now))!
  // Every row: flowStats cuts the period itself, and reads the week before last too.
  const { runs, nodes, lastRuns, versionStarts } = log.stats()
  return { since, list: flowStats(FLOWS, runs, nodes, { days: stats, now: new Date(now), lastRuns, versionStarts }) }
}
const entry = (list: FlowStats[], id: string) => list.find(s => s.id === id)!

describe("flowStats", () => {
  const log = fixture()

  it("gives every figure of each Flow over all time", () => {
    const { list } = statsOf(log, "all")
    expect(list.map(s => s.id)).toEqual(["alpha", "beta", "empty"])
    const alpha = entry(list, "alpha")
    expect(alpha).toMatchObject({
      id: "alpha", name: "Flow alpha", version: 2, enabled: true, trigger: { kind: "cron", detail: "cron 0 9 * * *" },
      runs: 5, byStatus: { succeeded: 2, failed: 1, stuck: 0, stopped: 1, running: 0, waiting: 1 },
      // Finished Runs took 10, 20, 11 (21 less 10 waiting) and 5 minutes.
      timeSec: { median: 600, p90: 1200 },
      reworkRuns: 1,
      lastRunAt: new Date(NOW - 60 * MIN).toISOString(),
      nextRunAt: expect.stringMatching(/^2026-12-2[12]T/),
    })
    expect(alpha.costUsd.total).toBeCloseTo(4)
    expect(alpha.costUsd.avg).toBeCloseTo(0.8)
    expect(alpha.costUsd.perSuccess).toBeCloseTo(2)
    expect(alpha.costUsd.wasted).toBeCloseTo(2.5)
    expect(alpha.perDay).toHaveLength(21)
    expect(alpha.perDay.reduce((a, b) => a + b, 0)).toBe(5)
    expect(alpha.perDay.slice(-3)).toEqual([1, 1, 2])
    expect(alpha.versions).toEqual([
      { version: 2, runs: 4, successRate: 1 / 3, medianSec: 660, avgCostUsd: expect.closeTo(0.75), liveAt: expect.any(String) },
      { version: 1, runs: 1, successRate: 1, medianSec: 600, avgCostUsd: 1, liveAt: expect.any(String) },
    ])
    expect(alpha.nodes).toEqual([{ id: "build", type: "script", costUsd: expect.closeTo(4), timeSec: (10 + 5 + 5 + 10 + 11 + 5) * 60, failures: 1 }])
    expect(alpha.endings).toEqual(expect.arrayContaining([{ reason: "budget spent", runs: 1 }, { reason: "stopped by a person", runs: 1 }]))
    expect(alpha.endings).toHaveLength(2)

    const beta = entry(list, "beta")
    expect(beta).toMatchObject({ trigger: { kind: "manual", detail: "manual" }, runs: 3, byStatus: { stuck: 1, failed: 1, running: 1 }, reworkRuns: 0 })
    expect(beta.nextRunAt).toBeUndefined()
    // v2's only Run is still going: no success rate yet, rather than none succeeded.
    expect(beta.versions[0]).toEqual({ version: 2, runs: 1, successRate: null, medianSec: null, avgCostUsd: expect.closeTo(0.2), liveAt: expect.any(String) })
    expect(beta.versions[1]).toMatchObject({ version: 1, runs: 2, successRate: 0 })
    expect(beta.endings).toEqual([{ reason: "build failed", runs: 1 }, { reason: "no edge out of build matched", runs: 1 }])
    expect(beta.costUsd.perSuccess).toBeNull()
    // Every Run that didn't succeed counts as wasted, the running b3 included.
    expect(beta.costUsd.wasted).toBeCloseTo(0.45)
  })

  it("gives the last Run even when it started before the period", () => {
    const { list } = statsOf(log, 7, NOW + 10 * DAY)
    expect(entry(list, "alpha")).toMatchObject({ runs: 0, lastRunAt: new Date(NOW - 60 * MIN).toISOString() })
    expect(entry(list, "beta").lastRunAt).toBe(new Date(NOW - 60 * MIN).toISOString())
    expect(entry(list, "empty").lastRunAt).toBeNull()
  })

  it("is read the same from the log and the folder, as the route and the fl0 adapter read it", async () => {
    const flows = { list: async () => FLOWS }
    expect(await readFlowStats({ flows, log }, 7, new Date(NOW))).toEqual(statsOf(log, 7).list)
    expect(await readFlowStats({ flows }, "all", new Date(NOW))).toEqual(flowStats(FLOWS, [], [], { days: "all", now: new Date(NOW) }))
  })

  it("cuts the period at 7 and 30 days", () => {
    const week = statsOf(log, 7)
    const month = statsOf(log, 30)
    expect(entry(week.list, "alpha")).toMatchObject({ runs: 4, versions: [expect.objectContaining({ version: 2, runs: 4 })] })
    expect(entry(week.list, "alpha").perDay).toEqual([0, 0, 0, 0, 1, 1, 2])
    expect(entry(month.list, "alpha").runs).toBe(5)
    expect(entry(month.list, "alpha").perDay).toHaveLength(30)
    expect(entry(month.list, "beta").runs).toBe(2)
    expect(entry(statsOf(log, "all").list, "beta").runs).toBe(3)
  })

  it("lists a Flow with no Runs, with zeros and no median", () => {
    const empty = entry(statsOf(log, 7).list, "empty")
    expect(empty).toMatchObject({
      runs: 0, byStatus: { succeeded: 0, failed: 0, stuck: 0, stopped: 0, running: 0, waiting: 0 },
      timeSec: { median: null, p90: null }, costUsd: { total: 0, avg: 0, perSuccess: null, wasted: 0 },
      perDay: [0, 0, 0, 0, 0, 0, 0], lastRunAt: null, versions: [], nodes: [], endings: [], reworkRuns: 0,
    })
    expect(entry(statsOf(log, "all").list, "empty").perDay).toEqual([])
  })

  it("groups reasons into the shapes the engine writes, and anything else as other", () => {
    const ids = new Set(["build", "review", "review-fail"])
    expect(endingOf("run budget of $5 spent", ids)).toBe("budget spent")
    expect(endingOf("build: agent stopped: the run budget of $2.1 ran out ($1.85 was left when it started)", ids)).toBe("budget spent")
    expect(endingOf("stopped by sam", ids)).toBe("stopped by a person")
    // A sub-Flow's child stopped by a person, as the subflow executor words it.
    expect(endingOf(`build: child run 1a2b3c of "deploy" stopped: stopped by sam`, ids)).toBe("stopped by a person")
    expect(endingOf("review: no answer within 60 min; review-fail reached its limit of 3", ids)).toBe("review-fail reached its limit")
    expect(endingOf("no edge out of build matched", ids)).toBe("no edge out of build matched")
    expect(endingOf("build ended failed", ids)).toBe("build failed")
    expect(endingOf("no workspace: clone failed for sam", ids)).toBe("no workspace")
  })

  it("never passes on a login, a name or an email in a reason", () => {
    const ids = new Set(["build"])
    expect(endingOf("build: push failed for sam.doe@example.com: denied", ids)).toBe("build failed")
    expect(endingOf("push failed for sam.doe@example.com: denied", ids)).toBe("other")
    expect(endingOf("Sam Doe: review asked (sam) to look", ids)).toBe("other")
    expect(endingOf("no edge out of sam matched", ids)).toBe("other")
    expect(endingOf("sam ended failed", ids)).toBe("other")
  })

  it("never names the person who stopped a Run", () => {
    const { list } = statsOf(log, "all")
    expect(JSON.stringify(list)).not.toContain("jdoe")
    expect(JSON.stringify(list)).not.toContain("sam")
  })

  it("leaves tokens out until a Run records them", () => {
    expect(entry(statsOf(log, "all").list, "alpha")).not.toHaveProperty("tokens")
    const withTokens = flowStats(FLOWS, [{ id: "t", flowId: "beta", flowVersion: 1, status: "succeeded", startedAt: new Date(NOW).toISOString(), costUsd: 0, waitingMs: 0, reworked: false, tokens: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0 } }], [], { days: 7, now: new Date(NOW) })
    expect(entry(withTokens, "beta").tokens).toEqual({ input: 3, output: 2, cacheRead: 1, cacheWrite: 0, runs: 1 })
  })
})

describe("parseDays", () => {
  it("takes 7, 30 or all, 30 when left out, and nothing else", () => {
    expect(parseDays(undefined, new Date(NOW))?.stats).toBe(30)
    expect(parseDays("all", new Date(NOW))).toEqual({ stats: "all" })
    expect(parseDays("7", new Date(NOW))?.since).toBe("2026-12-15T00:00:00.000Z")
    expect(parseDays("14", new Date(NOW))).toBeUndefined()
  })
})

describe("flowStats trends", () => {
  const iso = (daysAgo: number, hour = 10) => new Date(Date.parse("2026-12-21T00:00:00.000Z") - daysAgo * DAY + hour * 60 * MIN).toISOString()
  const run = (id: string, daysAgo: number, over: Partial<RunStatsRow> = {}): RunStatsRow => ({
    id, flowId: "beta", flowVersion: 1, status: "succeeded", startedAt: iso(daysAgo), finishedAt: iso(daysAgo, 11), costUsd: 1, waitingMs: 0, reworked: false, ...over,
  })
  const statsOfRows = (rows: RunStatsRow[], days: 7 | 30 | "all" = 7, versionStarts?: { flowId: string; version: number; at: string }[]) =>
    entry(flowStats(FLOWS, rows, [], { days, now: new Date(NOW), versionStarts }), "beta")

  it("gives each day's Runs, average cost and success rate, null on a day with none finished", () => {
    const beta = statsOfRows([run("a", 0, { costUsd: 2 }), run("b", 0, { status: "failed" }), run("c", 2, { status: "running", finishedAt: undefined })])
    expect(beta.daily).toHaveLength(7)
    expect(beta.daily.at(-1)).toMatchObject({ day: "2026-12-21", runs: 2, finished: 2, avgCostUsd: 1.5, successRate: 0.5 })
    expect(beta.daily.at(-3)).toMatchObject({ day: "2026-12-19", runs: 1, finished: 0, successRate: null })
    expect(beta.daily[0]).toMatchObject({ day: "2026-12-15", runs: 0, avgCostUsd: null, successRate: null })
  })

  it("marks each version live on the day its first Run started, from all time when it is known", () => {
    const beta = statsOfRows([run("a", 5), run("b", 3, { flowVersion: 2 }), run("c", 1, { flowVersion: 2 })], 7, [{ flowId: "beta", version: 1, at: iso(40) }])
    expect(beta.versions.find(v => v.version === 2)!.liveAt).toBe(iso(3))
    expect(beta.versions.find(v => v.version === 1)!.liveAt).toBe(iso(40))
  })

  it("splits the last 7 days from the 7 before, whatever the period", () => {
    const beta = statsOfRows([run("a", 0, { costUsd: 3 }), run("b", 6, { costUsd: 1, status: "failed" }), run("c", 7, { costUsd: 1 }), run("d", 13, { costUsd: 1 }), run("e", 14, { costUsd: 9 })])
    expect(beta.runs).toBe(2)
    expect(beta.weekOnWeek).toEqual({
      last: { runs: 2, successRate: 0.5, costPerRunUsd: 2, medianSec: 3600 },
      prior: { runs: 2, successRate: 1, costPerRunUsd: 1, medianSec: 3600 },
    })
  })

  it("counts Runs that recorded tokens, and leaves a day without them null", () => {
    const none = statsOfRows([run("a", 0)])
    expect(none.tokens).toBeUndefined()
    expect(none.daily.at(-1)).toMatchObject({ tokensIn: null, tokensOut: null, cacheRate: null })
    const some = statsOfRows([run("a", 0, { tokens: { input: 100, output: 40, cacheRead: 300, cacheWrite: 0 } }), run("b", 0)])
    expect(some.tokens).toEqual({ input: 100, output: 40, cacheRead: 300, cacheWrite: 0, runs: 1 })
    expect(some.daily.at(-1)).toMatchObject({ tokensIn: 100, tokensOut: 40, cacheRate: 0.75 })
    // Cache writes count as input in the hit rate.
    const writes = statsOfRows([run("a", 0, { tokens: { input: 100, output: 40, cacheRead: 300, cacheWrite: 100 } })])
    expect(writes.daily.at(-1)!.cacheRate).toBe(0.6)
  })

  it("gives budget headroom over the Runs that had a budget, and counts those that hit it", () => {
    expect(statsOfRows([run("a", 0)]).budget).toBeUndefined()
    const beta = statsOfRows([
      run("a", 0, { budgetUsd: 4, spentUsd: 1 }),
      run("b", 0, { budgetUsd: 4, spentUsd: 4 }),
      run("c", 0, { budgetUsd: 4, spentUsd: 2, status: "failed", reason: "run budget of $4.00 spent" }),
      run("d", 0),
    ])
    expect(beta.budget).toEqual({ runsWithBudget: 3, hit: 2, maxUsedPct: 100, medianUsedPct: 50 })
  })
})

describe("readFlowStats reviewers", () => {
  // FL0-228: a Run's events are folded once per log, so a page load doesn't read the whole event log again.
  it("reads no finished Run's events a second time, nor reviews from before the Runs it pairs", async () => {
    let clock = NOW - 3 * DAY
    const log = new SqliteEventLog(openDb(":memory:"), () => new Date((clock += MIN)))
    const judged: FlowEntry = {
      id: "judged", file: "judged.json", ok: true,
      flow: Flow.parse({
        id: "judged", name: "Judged", version: 1, policy: { budgetUsd: 5 },
        nodes: [
          { type: "trigger", id: "start", label: "Go", source: "manual", x: 0, y: 0 },
          { type: "agent", id: "judge", label: "Judge", prompt: "Review it", output: {}, x: 100, y: 0 },
          { type: "end", id: "done", label: "Done", x: 200, y: 0 },
        ],
        edges: [{ id: "start-judge", from: { node: "start", port: "out" }, to: { node: "judge", port: "in" } }, { id: "judge-done", from: { node: "judge", port: "out" }, to: { node: "done", port: "in" } }],
      }),
    }
    const review = (runId: string, pr: number, state: string) => {
      log.append({ kind: "run.started", runId, flowId: "merger", flowVersion: 1, trigger: { number: pr, url: `https://github.com/acme/app/pull/${pr}`, head: "b", reviewId: runId, state, author: "sam", body: "", commit: "c" } })
      log.append({ kind: "run.finished", runId, status: "succeeded" })
    }
    review("old-review", 1, "APPROVED")
    log.append({ kind: "run.started", runId: "j1", flowId: "judged", flowVersion: 1, trigger: {} })
    log.append({ kind: "node.finished", runId: "j1", nodeId: "judge", output: { approved: true, pr: "https://github.com/acme/app/pull/1" }, costUsd: 0.4 })
    log.append({ kind: "run.finished", runId: "j1", status: "succeeded" })
    review("new-review", 1, "CHANGES_REQUESTED")
    const read: string[] = []
    const counted = Object.assign(Object.create(log) as SqliteEventLog, { read: (runId: string) => (read.push(runId), log.read(runId)) })
    const flows = { list: async () => [judged] }

    const first = await readFlowStats({ flows, log: counted }, "all", new Date(NOW))
    expect(first[0]!.reviewers).toMatchObject([{ nodeId: "judge", paired: 1, falseApproves: ["j1"] }])
    expect(read).not.toContain("old-review")
    read.length = 0
    const again = await readFlowStats({ flows, log: counted }, "all", new Date(NOW))
    expect(again).toEqual(first)
    expect(read).toEqual([])
  })
})

describe("readFlowStats reviewers of an older version", () => {
  it("keeps a reviewer an earlier version had, though the Flow's graph no longer has one", async () => {
    let clock = NOW - 3 * DAY
    const log = new SqliteEventLog(openDb(":memory:"), () => new Date((clock += MIN)))
    const graph = (version: number, reviewer: boolean) => Flow.parse({
      id: "judged", name: "Judged", version, policy: { budgetUsd: 5 },
      nodes: [
        { type: "trigger", id: "start", label: "Go", source: "manual", x: 0, y: 0 },
        reviewer ? { type: "agent", id: "judge", label: "Judge", prompt: "Review it", output: {}, x: 100, y: 0 } : { type: "script", id: "judge", label: "Judge", cmd: ["true"], x: 100, y: 0 },
        { type: "end", id: "done", label: "Done", x: 200, y: 0 },
      ],
      edges: [{ id: "start-judge", from: { node: "start", port: "out" }, to: { node: "judge", port: "in" } }, { id: "judge-done", from: { node: "judge", port: "out" }, to: { node: "done", port: "in" } }],
    })
    log.append({ kind: "run.started", runId: "j1", flowId: "judged", flowVersion: 1, trigger: {} })
    log.append({ kind: "node.finished", runId: "j1", nodeId: "judge", output: { approved: true }, costUsd: 0.4 })
    log.append({ kind: "run.finished", runId: "j1", status: "succeeded" })
    const flows = { list: async () => [{ id: "judged", file: "judged.json", ok: true, flow: graph(2, false) } as FlowEntry] }
    const versions = { get: (id: string, version: number) => (version === 1 ? { flow: graph(1, true) } : undefined) }

    const [judged] = await readFlowStats({ flows, log, versions: versions as never }, "all", new Date(NOW))
    expect(judged!.reviewers).toMatchObject([{ nodeId: "judge", runs: 1, paired: 0 }])
  })
})
