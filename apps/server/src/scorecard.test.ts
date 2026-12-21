import type { RunSummary } from "@fl0/db"
import type { RunEvent, RunStatus, Stamped } from "@fl0/engine"
import { describe, expect, it } from "vitest"
import { SMALL_SAMPLE, buildScorecard, cachedPrState, finishedRunsOf, foldEquivalent, nameGraphs, formatScorecard, parsePrUrl, prStateFrom, scoreRun, type PrOutcome, type ScoredRun } from "./scorecard.ts"

// Omit over a union keeps only the keys every member has, so each node event is taken apart on its own.
type Step = Extract<RunEvent, { kind: `node.${string}` }> extends infer E ? (E extends unknown ? Omit<E, "runId"> : never) : never

let seq = 0
let runNumber = 0

// One finished Run as the event log holds it: its summary, and its events a second apart.
function run(flowVersion: number, status: RunStatus, durationSec: number, steps: Step[], flowId = "t", flowHash?: string) {
  const id = `run-${++runNumber}`
  const startedAt = new Date(Date.UTC(2026, 0, 1, 0, runNumber)).toISOString()
  const finishedAt = new Date(Date.parse(startedAt) + durationSec * 1000).toISOString()
  const summary: RunSummary = { id, flowId, flowVersion, ...(flowHash && { flowHash }), status, startedAt, finishedAt }
  const events = [
    { kind: "run.started", runId: id, flowId, flowVersion, trigger: {}, seq: ++seq, at: startedAt },
    ...steps.map(step => ({ ...step, runId: id, seq: ++seq, at: startedAt })),
    { kind: "run.finished", runId: id, status, seq: ++seq, at: finishedAt },
  ] as Stamped[]

  return { summary, events }
}

const scored = (...args: Parameters<typeof run>) => {
  const { summary, events } = run(...args)
  return scoreRun(summary, events)
}

const pr = (n: number) => `https://github.com/acme/widgets/pull/${n}`
const opened = (n: number, costUsd: number): Step[] => [
  { kind: "node.started", nodeId: "build" },
  { kind: "node.finished", nodeId: "build", output: "built", costUsd },
  { kind: "node.finished", nodeId: "pr", output: { number: n, url: pr(n), created: true }, costUsd: 0 },
]

describe("scoreRun", () => {
  it("sums cost over finished, failed and retried attempts, and times the Run from start to finish", () => {
    const one = scored(1, "failed", 90, [
      { kind: "node.finished", nodeId: "plan", output: "ok", costUsd: 0.5 },
      { kind: "node.retrying", nodeId: "build", attempt: 1, cause: "rate-limit", delaySec: 1, reason: "429", costUsd: 0.25 },
      { kind: "node.failed", nodeId: "build", reason: "boom", costUsd: 1 },
    ])

    expect(one).toMatchObject({ flowVersion: 1, status: "failed", costUsd: 1.75, durationMs: 90_000, endedAt: "build" })
  })

  it("ends a Run that didn't succeed at its last failed node, or else the last node before it finished", () => {
    const failed = scored(1, "failed", 1, [
      { kind: "node.failed", nodeId: "build", reason: "boom" },
      { kind: "node.started", nodeId: "tell" },
      { kind: "node.finished", nodeId: "tell", output: "told", costUsd: 0 },
    ])
    const stuck = scored(1, "stuck", 1, [
      { kind: "node.finished", nodeId: "plan", output: "ok", costUsd: 0 },
      { kind: "node.started", nodeId: "review" },
      { kind: "node.log", nodeId: "review", entry: { kind: "text", text: "hm" } as never },
    ])

    expect(failed.endedAt).toBe("build")
    expect(stuck.endedAt).toBe("review")
    expect(scored(1, "succeeded", 1, opened(1, 0)).endedAt).toBeUndefined()
  })

  it("finds the last PR URL a node output, in a string or inside an object", () => {
    expect(scored(1, "succeeded", 1, opened(7, 0)).prUrl).toBe(pr(7))
    expect(scored(1, "succeeded", 1, [
      { kind: "node.finished", nodeId: "a", output: `see ${pr(3)}.`, costUsd: 0 },
      { kind: "node.finished", nodeId: "b", output: { text: `opened ${pr(4)}/files, done` }, costUsd: 0 },
    ]).prUrl).toBe(pr(4))
    expect(scored(1, "succeeded", 1, [{ kind: "node.finished", nodeId: "a", output: "nothing", costUsd: 0 }]).prUrl).toBeUndefined()
  })
})

describe("parsePrUrl", () => {
  it("reads the repo and number", () => {
    expect(parsePrUrl(pr(42))).toEqual({ repo: "acme/widgets", number: 42 })
    expect(parsePrUrl("https://example.com/x")).toBeUndefined()
  })
})

describe("prStateFrom", () => {
  // A readPullRequest that answers from a table by PR number and records what it was asked.
  const stubbed = (states: Record<number, { open: boolean; merged: boolean }>) => {
    const asked: unknown[] = []
    const op = {
      input: { parse: (input: unknown) => ({ ...(input as object), intervalSec: 3 }) },
      run: async (input: unknown) => {
        asked.push(input)
        return { title: "t", ...states[(input as { number: number }).number]! }
      },
    }

    return { op, asked }
  }

  it("reads merged, closed and open from what the GitHub op says of the PR", async () => {
    const { op } = stubbed({ 1: { open: false, merged: true }, 2: { open: false, merged: false }, 3: { open: true, merged: false } })
    const prState = prStateFrom(op)

    expect(await Promise.all([prState(pr(1)), prState(pr(2)), prState(pr(3))])).toEqual(["merged", "closed", "open"])
  })

  it("asks for the URL's repo and number, without waiting for GitHub to work out whether the PR merges", async () => {
    const { op, asked } = stubbed({ 42: { open: true, merged: false } })
    await prStateFrom(op)(pr(42))

    expect(asked).toEqual([{ repo: "acme/widgets", number: 42, timeoutSec: 0, intervalSec: 3 }])
  })

  it("reads nothing for a URL that isn't a PR's, or when the adapter has no such op", async () => {
    const { op, asked } = stubbed({})

    expect(await prStateFrom(op)("https://example.com/x")).toBeUndefined()
    expect(await prStateFrom(undefined)(pr(1))).toBeUndefined()
    expect(asked).toEqual([])
  })
})

// Two versions: v1 with a failure and a stuck Run, v2 with three PRs that end three ways.
function fixture(): ScoredRun[] {
  return [
    scored(1, "succeeded", 60, opened(1, 1)),
    scored(1, "failed", 120, [{ kind: "node.finished", nodeId: "plan", output: "ok", costUsd: 2 }, { kind: "node.failed", nodeId: "build", reason: "boom", costUsd: 1 }]),
    scored(1, "failed", 180, [{ kind: "node.retrying", nodeId: "build", attempt: 1, cause: "x", delaySec: 1, reason: "r", costUsd: 1 }, { kind: "node.failed", nodeId: "build", reason: "boom", costUsd: 1 }]),
    scored(1, "stuck", 240, [{ kind: "node.started", nodeId: "review" }]),
    scored(2, "succeeded", 30, opened(2, 4)),
    scored(2, "succeeded", 40, opened(3, 5)),
    scored(2, "succeeded", 50, opened(4, 6)),
    scored(2, "stopped", 10, [{ kind: "node.started", nodeId: "plan" }, { kind: "node.waiting", nodeId: "plan", until: "2026-01-02T00:00:00.000Z" }]),
  ]
}

const outcomes: Record<string, PrOutcome> = { [pr(1)]: "merged", [pr(2)]: "merged", [pr(3)]: "closed", [pr(4)]: "open" }

describe("buildScorecard", () => {
  it("gives one row per Flow version, oldest version first, with its Runs counted by status", async () => {
    const rows = await buildScorecard(fixture().reverse(), async url => outcomes[url])

    expect(rows.map(r => [r.flowVersion, r.runs, r.statuses])).toEqual([
      [1, 4, { succeeded: 1, failed: 2, stuck: 1, stopped: 0 }],
      [2, 4, { succeeded: 3, failed: 0, stuck: 0, stopped: 1 }],
    ])
  })

  it("lists where the Runs that didn't succeed ended, most common first", async () => {
    const [v1, v2] = await buildScorecard(fixture(), async url => outcomes[url])

    expect(v1!.endings).toEqual([{ nodeId: "build", runs: 2, statuses: { failed: 2 } }, { nodeId: "review", runs: 1, statuses: { stuck: 1 } }])
    expect(v2!.endings).toEqual([{ nodeId: "plan", runs: 1, statuses: { stopped: 1 } }])
  })

  it("reports median and p90 cost and duration by nearest rank", async () => {
    const [v1, v2] = await buildScorecard(fixture(), async url => outcomes[url])

    // v1 costs 1, 3, 2, 0 and lasts 60, 120, 180, 240s.
    expect(v1).toMatchObject({ costUsd: { median: 1, p90: 3 }, durationMs: { median: 120_000, p90: 240_000 } })
    expect(v2).toMatchObject({ costUsd: { median: 4, p90: 6 }, durationMs: { median: 30_000, p90: 50_000 } })
  })

  it("grades each Run that opened a PR by what became of it, reading each PR once", async () => {
    const asked: string[] = []
    const again = scored(2, "succeeded", 1, opened(2, 0))
    const [v1, v2] = await buildScorecard([...fixture(), again], async url => {
      asked.push(url)
      return outcomes[url]
    })

    expect(v1!.prs).toEqual({ runs: 1, merged: 1, closed: 0, open: 0, unknown: 0 })
    expect(v2!.prs).toEqual({ runs: 4, merged: 2, closed: 1, open: 1, unknown: 0 })
    expect(asked.sort()).toEqual([pr(1), pr(2), pr(3), pr(4)])
  })

  it("counts a PR it couldn't read as unknown instead of failing", async () => {
    const [v1, v2] = await buildScorecard(fixture(), async url => {
      if (url === pr(2)) throw new Error("gh: not found")
      return url === pr(3) ? undefined : outcomes[url]
    })

    expect(v1!.prs).toEqual({ runs: 1, merged: 1, closed: 0, open: 0, unknown: 0 })
    expect(v2!.prs).toEqual({ runs: 3, merged: 0, closed: 0, open: 1, unknown: 2 })
  })
})

describe("formatScorecard", () => {
  it("prints a small sample as counts, one aligned row per version", async () => {
    const lines = formatScorecard(await buildScorecard(fixture(), async url => outcomes[url]))

    expect(lines).toEqual([
      "version  runs  succeeded  failed  stuck  stopped  ended at   cost med / p90  time med / p90  PRs merged  closed  open",
      "v1          4  1/4        2/4     1/4    0/4      build (2)  $1.00 / $3.00   2m 0s / 4m 0s   1/1         0/1     0/1",
      "v2          4  3/4        0/4     0/4    1/4      plan (1)   $4.00 / $6.00   30s / 50s       1/3         1/3     1/3",
    ])
  })

  it("prints shares as percentages once a version has 5 Runs, and PR shares once 5 of them opened a PR", async () => {
    expect(SMALL_SAMPLE).toBe(5)
    const many = [
      ...Array.from({ length: 4 }, (_, i) => scored(3, "succeeded", 60, opened(100 + i, 1))),
      ...Array.from({ length: 3 }, () => scored(3, "failed", 3700, [{ kind: "node.failed", nodeId: "build", reason: "boom", costUsd: 2 }])),
      ...Array.from({ length: 5 }, (_, i) => scored(4, "succeeded", 60, opened(200 + i, 1))),
    ]
    const [, v3, v4] = formatScorecard(await buildScorecard(many, async url => (url.endsWith("0") ? "closed" : "merged")))

    expect(v3!.split(/\s{2,}/)).toEqual(["v3", "7", "57%", "43%", "0%", "0%", "build (3)", "$1.00 / $2.00", "1m 0s / 1h 1m", "3/4", "1/4", "0/4"])
    expect(v4!.split(/\s{2,}/)).toEqual(["v4", "5", "100%", "0%", "0%", "0%", "-", "$1.00 / $1.00", "1m 0s / 1m 0s", "80%", "20%", "0%"])
  })

  it("leaves the PR columns empty when no Run opened one, and says how many it couldn't read", async () => {
    const none = formatScorecard(await buildScorecard([scored(1, "failed", 1, [{ kind: "node.failed", nodeId: "build", reason: "boom" }])], async () => undefined))
    const unread = formatScorecard(await buildScorecard([scored(1, "succeeded", 1, opened(1, 0)), scored(1, "succeeded", 1, opened(2, 0))], async url => (url === pr(1) ? "merged" : undefined)))

    expect(none[1]).toMatch(/-\s+-\s+-$/)
    expect(unread[1]).toMatch(/1\/2\s+0\/2\s+0\/2 \(1 unread\)$/)
  })

  it("says so when the Flow has no finished Runs", () => {
    expect(formatScorecard([])).toEqual(["no finished runs"])
  })
})

describe("finishedRunsOf", () => {
  const summaries = () => {
    const mine = [run(1, "succeeded", 1, []), run(1, "failed", 1, []), run(2, "stopped", 1, [])].map(r => r.summary)
    const other = run(1, "succeeded", 1, [], "other").summary
    const running: RunSummary = { id: "run-live", flowId: "t", flowVersion: 2, status: "running", startedAt: "2026-02-01T00:00:00.000Z" }

    // Newest first, as the event log lists them.
    return { mine, all: [running, other, ...mine.toReversed()] }
  }

  it("keeps the Flow's finished Runs", () => {
    const { mine, all } = summaries()

    expect(finishedRunsOf(all, "t").map(r => r.id)).toEqual(mine.toReversed().map(r => r.id))
  })

  it("keeps only the newest N with --last", () => {
    const { mine, all } = summaries()

    expect(finishedRunsOf(all, "t", 2).map(r => r.id)).toEqual([mine[2]!.id, mine[1]!.id])
  })
})

describe("graphs within a version", () => {
  it("gives Runs on one version but two graphs a row each, and Runs with no hash a row under their version", async () => {
    const rows = await buildScorecard([
      scored(1, "succeeded", 1, [], "t"),
      scored(2, "succeeded", 1, [], "t", "bbbbbbbbbbbb"),
      scored(2, "failed", 1, [{ kind: "node.failed", nodeId: "build", reason: "boom" }], "t", "aaaaaaaaaaaa"),
      scored(2, "succeeded", 1, [], "t", "bbbbbbbbbbbb"),
    ], async () => undefined)

    expect(rows.map(r => [r.flowVersion, r.flowHash, r.runs])).toEqual([[1, undefined, 1], [2, "aaaaaaaaaaaa", 1], [2, "bbbbbbbbbbbb", 2]])
  })

  it("labels a version by its hash only when it has two rows", async () => {
    const rows = await buildScorecard([
      scored(1, "succeeded", 1, [], "t", "cccccccccccc"),
      scored(2, "succeeded", 1, [], "t", "aaaaaaaaaaaa"),
      scored(2, "succeeded", 1, [], "t", "bbbbbbbbbbbb"),
    ], async () => undefined)

    expect(formatScorecard(rows).slice(1).map(line => line.split(" ")[0])).toEqual(["v1", "v2·aaaaaaa", "v2·bbbbbbb"])
  })
})

describe("cachedPrState", () => {
  it("reads each PR once for the life of the process", async () => {
    const asked: string[] = []
    const prState = cachedPrState(async url => {
      asked.push(url)
      return "merged"
    })

    expect(await Promise.all([prState(pr(1)), prState(pr(1)), prState(pr(2))])).toEqual(["merged", "merged", "merged"])
    expect(await prState(pr(1))).toBe("merged")
    expect(asked).toEqual([pr(1), pr(2)])
  })

  it("reads an open PR again next time, since it may yet merge", async () => {
    const asked: string[] = []
    const answers: (PrOutcome | undefined)[] = ["open", undefined, "merged", "closed"]
    const prState = cachedPrState(async url => {
      asked.push(url)
      return answers.shift()
    })

    expect(await prState(pr(1))).toBe("open")
    expect(await prState(pr(1))).toBeUndefined()
    expect(await prState(pr(1))).toBe("merged")
    expect(await prState(pr(1))).toBe("merged")
    expect(asked).toHaveLength(3)
  })

  it("forgets a read that failed, so the next asks again", async () => {
    let calls = 0
    const prState = cachedPrState(async () => {
      if (++calls === 1) throw new Error("rate limited")
      return "open"
    })

    await expect(prState(pr(1))).rejects.toThrow("rate limited")
    expect(await prState(pr(1))).toBe("open")
  })
})

describe("foldEquivalent", () => {
  const graphs = [{ version: 3, hash: "cccccccccccc" }, { version: 2, hash: "aaaaaaaaaaaa" }, { version: 1, hash: "aaaaaaaaaaaa" }]

  it("scores a version with the oldest that has its graph, so medians come from their Runs together", async () => {
    const cost = (version: number, hash: string | undefined, usd: number) => scored(version, "succeeded", 1, [{ kind: "node.finished", nodeId: "a", output: "", costUsd: usd }], "t", hash)
    const runs = [cost(1, "aaaaaaaaaaaa", 1), cost(1, "aaaaaaaaaaaa", 10), cost(1, undefined, 11), cost(2, "aaaaaaaaaaaa", 5), cost(2, "aaaaaaaaaaaa", 6), cost(3, "cccccccccccc", 7)]
    const apart = await buildScorecard(runs, async () => undefined)
    const together = await buildScorecard(foldEquivalent(runs, graphs), async () => undefined)

    expect(apart.map(r => [r.flowVersion, r.costUsd.median])).toEqual([[1, 11], [1, 1], [2, 5], [3, 7]])
    expect(together.map(r => [r.flowVersion, r.flowHash, r.versions, r.runs, r.costUsd.median])).toEqual([
      [1, "aaaaaaaaaaaa", [1, 2], 5, 6],
      [3, "cccccccccccc", [3], 1, 7],
    ])
  })

  it("leaves a Run alone when its graph can't be told", async () => {
    const twoGraphs = [{ version: 4, hash: "dddddddddddd" }, { version: 4, hash: "eeeeeeeeeeee" }]
    const run = scored(4, "succeeded", 1, [], "t")

    expect(foldEquivalent([run], twoGraphs)).toEqual([run])
  })
})

describe("foldEquivalent with Runs on only one of two ≡ versions", () => {
  it("lists every version with the graph on the row, so each finds it", async () => {
    const graphs = [{ version: 2, hash: "aaaaaaaaaaaa" }, { version: 1, hash: "aaaaaaaaaaaa" }]
    const rows = await buildScorecard(foldEquivalent([scored(2, "succeeded", 1, [], "t", "aaaaaaaaaaaa")], graphs), async () => undefined)

    expect(rows.map(r => [r.flowVersion, r.versions, r.runs])).toEqual([[1, [1, 2], 1]])
  })
})

describe("nameGraphs", () => {
  it("counts a Run from before Runs named their graph under its version's one graph, so a version's old and new Runs make one row", async () => {
    const graphs = [{ version: 1, hash: "aaaaaaaaaaaa" }, { version: 2, hash: "bbbbbbbbbbbb" }, { version: 2, hash: "cccccccccccc" }]
    const runs = [
      scored(1, "succeeded", 1, [], "t", "aaaaaaaaaaaa"),
      scored(1, "failed", 1, [], "t"),
      scored(2, "succeeded", 1, [], "t", "bbbbbbbbbbbb"),
      scored(2, "failed", 1, [], "t"),
    ]
    const rows = await buildScorecard(nameGraphs(runs, graphs), async () => undefined)

    // v2 had two graphs, so its unnamed Run can't be put on either and keeps a row of its own.
    expect(rows.map(r => [r.flowVersion, r.flowHash, r.runs])).toEqual([[1, "aaaaaaaaaaaa", 2], [2, undefined, 1], [2, "bbbbbbbbbbbb", 1]])
  })
})

describe("foldEquivalent when a Run's own version stored no graph", () => {
  it("keeps the Run's version among the row's versions, so that version still finds it", async () => {
    const graphs = [{ version: 1, hash: "aaaaaaaaaaaa" }]
    const rows = await buildScorecard(foldEquivalent([scored(2, "succeeded", 1, [], "t", "aaaaaaaaaaaa")], graphs), async () => undefined)

    expect(rows.map(r => [r.flowVersion, r.versions, r.runs])).toEqual([[1, [1, 2], 1]])
  })
})
