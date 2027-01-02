import { readFileSync } from "node:fs"
import { SqliteEventLog, openDb } from "@fl0/db"
import { describe, expect, it } from "vitest"
import { formatReviewers, reviewersOf, type ReviewerAgreement } from "./reviewer-agreement.ts"

const REVIEWERS = ["review", "code-review", "gpt-review", "browser-review"] as const
type Verdicts = Partial<Record<(typeof REVIEWERS)[number], boolean>>

// An event log whose clock moves a minute per event, so every review lands after the Run it reviews.
function recorder() {
  let t = Date.parse("2027-01-01T00:00:00Z")
  const log = new SqliteEventLog(openDb(":memory:"), () => new Date((t += 60_000)))
  let n = 0
  const url = (pr: number) => `https://github.com/acme/app/pull/${pr}`

  // A ticket-to-PR Run whose child pr-review Run has the reviewers give their verdicts, and which opens the PR.
  const reviewTrigger = (pr: number, state: string, author = "alice") => ({ number: pr, url: url(pr), head: "b", reviewId: `r${n}`, state, author, body: "", commit: "c" })
  const ticketRun = (pr: number, verdicts: Verdicts, { version = 1, rerun, trigger = {} }: { version?: number; rerun?: Verdicts; trigger?: object } = {}) => {
    const runId = `t${++n}`
    log.append({ kind: "run.started", runId, flowId: "ticket-to-pr", flowVersion: version, trigger })
    log.append({ kind: "node.finished", runId, nodeId: "publish", output: { url: url(pr) }, costUsd: 0.5 })
    const child = `${runId}-review`
    log.append({ kind: "run.started", runId: child, flowId: "pr-review", flowVersion: 1, trigger: {}, parent: { runId, nodeId: "review" } })
    for (const round of [verdicts, rerun ?? {}]) {
      for (const [nodeId, approved] of Object.entries(round)) log.append({ kind: "node.finished", runId: child, nodeId, output: { approved, findings: [] }, costUsd: 0.25 * version })
    }
    log.append({ kind: "node.finished", runId: child, nodeId: "summary", output: { text: "no verdict here" }, costUsd: 0.1 })
    log.append({ kind: "run.finished", runId: child, status: "succeeded" })
    // The subflow node's own output carries approved too, but it isn't an agent Node.
    log.append({ kind: "node.finished", runId, nodeId: "review", output: { approved: true }, costUsd: 0 })
    log.append({ kind: "run.finished", runId, status: "succeeded" })
    return runId
  }
  const personReview = (pr: number, state: string, author = "alice") => {
    const runId = `m${++n}`
    log.append({ kind: "run.started", runId, flowId: "pr-merge", flowVersion: 1, trigger: reviewTrigger(pr, state, author) })
    log.append({ kind: "run.finished", runId, status: "succeeded" })
  }
  const types: Record<string, Record<string, string>> = {
    "ticket-to-pr": { publish: "command", review: "subflow" },
    "pr-review": { review: "agent", "code-review": "agent", "gpt-review": "agent", "browser-review": "agent", summary: "agent" },
  }
  const graphOf = (flowId: string) => {
    const nodes = types[flowId]
    // ticket-to-pr listens for reviews too, as a Flow that answers review comments would.
    const trigger = flowId === "ticket-to-pr" ? [{ id: "start", type: "trigger", event: "pr.review" }] : []
    return nodes ? { nodes: [...trigger, ...Object.entries(nodes).map(([id, type]) => ({ id, type }))] } : undefined
  }

  return { log, ticketRun, personReview, graphOf, reviewTrigger }
}

const row = (rows: ReviewerAgreement[], nodeId: string) => rows.find(r => r.nodeId === nodeId)!
const counts = (r: ReviewerAgreement) => ({ paired: r.paired, bothPass: r.bothPass, falseApproves: r.falseApproves.length, falseRejects: r.falseRejects, bothFail: r.bothFail })

describe("reviewersOf", () => {
  it("counts each reviewer's verdict against the person's first review of the Run's PR", () => {
    const { log, ticketRun, personReview, graphOf } = recorder()
    ticketRun(1, { review: true, "code-review": true, "gpt-review": false, "browser-review": true })
    personReview(1, "APPROVED")
    const fa = ticketRun(2, { review: true, "code-review": false, "gpt-review": true, "browser-review": true })
    personReview(2, "CHANGES_REQUESTED")
    personReview(2, "APPROVED")
    ticketRun(3, { review: false, "code-review": false, "gpt-review": true, "browser-review": true })
    personReview(3, "CHANGES_REQUESTED")

    const rows = reviewersOf(log, "ticket-to-pr", { graphOf })

    expect(rows.map(r => r.nodeId).toSorted()).toEqual([...REVIEWERS].toSorted())
    expect(counts(row(rows, "review"))).toEqual({ paired: 3, bothPass: 1, falseApproves: 1, falseRejects: 0, bothFail: 1 })
    expect(row(rows, "review").falseApproves).toEqual([fa])
    expect(row(rows, "review").truePassRate).toBe(1)
    expect(row(rows, "review").trueFailRate).toBe(0.5)
    expect(row(rows, "review").agreed).toBe(2)
    expect(counts(row(rows, "code-review"))).toEqual({ paired: 3, bothPass: 1, falseApproves: 0, falseRejects: 0, bothFail: 2 })
    expect(row(rows, "code-review").trueFailRate).toBe(1)
    expect(counts(row(rows, "gpt-review"))).toEqual({ paired: 3, bothPass: 0, falseApproves: 2, falseRejects: 1, bothFail: 0 })
    expect(row(rows, "gpt-review").truePassRate).toBe(0)
    expect(row(rows, "gpt-review").trueFailRate).toBe(0)
    expect(counts(row(rows, "browser-review"))).toEqual({ paired: 3, bothPass: 1, falseApproves: 2, falseRejects: 0, bothFail: 0 })
    expect(row(rows, "browser-review").costPerRunUsd).toBeCloseTo(0.25)
  })

  it("ignores reviews by bots, reviews from before the Run, and comments", () => {
    const { log, ticketRun, personReview, graphOf } = recorder()
    personReview(1, "CHANGES_REQUESTED")
    ticketRun(1, { review: true })
    personReview(1, "COMMENTED")
    personReview(1, "CHANGES_REQUESTED", "fl0-app[bot]")
    personReview(1, "APPROVED")

    expect(counts(row(reviewersOf(log, "ticket-to-pr", { graphOf }), "review"))).toEqual({ paired: 1, bothPass: 1, falseApproves: 0, falseRejects: 0, bothFail: 0 })
  })

  it("doesn't score a Run against the review that started it", () => {
    const { log, ticketRun, personReview, graphOf, reviewTrigger } = recorder()
    ticketRun(1, { review: false })
    personReview(1, "CHANGES_REQUESTED")
    ticketRun(1, { review: true }, { trigger: reviewTrigger(1, "CHANGES_REQUESTED") })
    personReview(1, "APPROVED")

    expect(counts(row(reviewersOf(log, "ticket-to-pr", { graphOf }), "review"))).toEqual({ paired: 2, bothPass: 1, falseApproves: 0, falseRejects: 0, bothFail: 1 })
  })

  it("takes a Node's last verdict in the Run and pays for every one", () => {
    const { log, ticketRun, personReview, graphOf } = recorder()
    ticketRun(1, { review: false }, { rerun: { review: true } })
    personReview(1, "APPROVED")

    const review = row(reviewersOf(log, "ticket-to-pr", { graphOf }), "review")
    expect(counts(review)).toEqual({ paired: 1, bothPass: 1, falseApproves: 0, falseRejects: 0, bothFail: 0 })
    expect(review.costPerRunUsd).toBeCloseTo(0.5)
  })

  it("keeps a Node no person has reviewed yet, with its cost and no rates", () => {
    const { log, ticketRun, graphOf } = recorder()
    ticketRun(1, { review: true })

    const review = row(reviewersOf(log, "ticket-to-pr", { graphOf }), "review")
    expect(review).toMatchObject({ runs: 1, paired: 0, truePassRate: null, trueFailRate: null })
    expect(review.costPerRunUsd).toBeCloseTo(0.25)
  })

  it("splits the counts by Flow version, newest first", () => {
    const { log, ticketRun, personReview, graphOf } = recorder()
    ticketRun(1, { review: true }, { version: 1 })
    personReview(1, "CHANGES_REQUESTED")
    ticketRun(2, { review: false }, { version: 2 })
    personReview(2, "CHANGES_REQUESTED")

    const review = row(reviewersOf(log, "ticket-to-pr", { graphOf }), "review")
    expect(review.byVersion.map(v => [v.flowVersion, v.falseApproves.length, v.bothFail])).toEqual([[2, 0, 1], [1, 1, 0]])
    expect(counts(review)).toEqual({ paired: 2, bothPass: 0, falseApproves: 1, falseRejects: 0, bothFail: 1 })
    expect(row(reviewersOf(log, "ticket-to-pr", { graphOf, last: 1 }), "review").byVersion.map(v => v.flowVersion)).toEqual([2])
  })
})

describe("reviewersOf, with one reviewer id in two subflows", () => {
  it("keeps each subflow's reviewer apart, whichever branches a Run takes", () => {
    let t = Date.parse("2027-01-01T00:00:00Z")
    const log = new SqliteEventLog(openDb(":memory:"), () => new Date((t += 60_000)))
    const run = (runId: string, branches: string[]) => {
      log.append({ kind: "run.started", runId, flowId: "f", flowVersion: 1, trigger: {} })
      for (const branch of branches) {
        const child = `${runId}-${branch}`
        log.append({ kind: "run.started", runId: child, flowId: "sub", flowVersion: 1, trigger: {}, parent: { runId, nodeId: branch } })
        log.append({ kind: "node.finished", runId: child, nodeId: "review", output: { approved: true }, costUsd: 0.1 })
        log.append({ kind: "run.finished", runId: child, status: "succeeded" })
      }
      log.append({ kind: "run.finished", runId, status: "succeeded" })
    }
    run("a", ["left"])
    run("b", ["right"])
    run("c", ["left", "right"])

    expect(reviewersOf(log, "f").map(r => [r.nodeId, r.runs]).toSorted()).toEqual([["left/review", 2], ["right/review", 2]])
  })
})

describe("formatReviewers", () => {
  it("prints each reviewer's agreement, false approves with their Runs, and cost", () => {
    const { log, ticketRun, personReview, graphOf } = recorder()
    const fa = ticketRun(1, { review: true, "code-review": false })
    personReview(1, "CHANGES_REQUESTED")

    const lines = formatReviewers(reviewersOf(log, "ticket-to-pr", { graphOf }))
    expect(lines[0]).toBe("Reviewers, against the person's first PR review")
    expect(lines[1]).toMatch(/^node\s+paired\s+agreed\s+✓ pass\s+✗ fail\s+false ✓\s+\$\/run$/)
    expect(lines.find(l => l.startsWith("review "))).toMatch(/review\s+1\s+0 of 1\s+-\s+0 of 1\s+1 \(t1\)\s+\$0\.25/)
    expect(lines.find(l => l.startsWith("code-review"))).toMatch(/code-review\s+1\s+1 of 1\s+-\s+1 of 1\s+0\s+\$0\.25/)
    expect(fa).toBe("t1")
  })

  it("prints a line per Flow version under each reviewer's total, newest first", () => {
    const { log, ticketRun, personReview, graphOf } = recorder()
    ticketRun(1, { review: true }, { version: 1 })
    personReview(1, "CHANGES_REQUESTED")
    ticketRun(2, { review: false }, { version: 2 })
    personReview(2, "CHANGES_REQUESTED")
    ticketRun(3, { review: true }, { version: 2 })
    personReview(3, "APPROVED")

    const lines = formatReviewers(reviewersOf(log, "ticket-to-pr", { graphOf }))
    const at = lines.findIndex(l => l.startsWith("review "))
    expect(lines[at]).toMatch(/^review\s+3\s+2 of 3\s+1 of 1\s+1 of 2\s+1 \(t1\)\s+\$0\.42$/)
    expect(lines[at + 1]).toMatch(/^  v2\s+2\s+2 of 2\s+1 of 1\s+1 of 1\s+0\s+\$0\.50$/)
    expect(lines[at + 2]).toMatch(/^  v1\s+1\s+0 of 1\s+-\s+0 of 1\s+1 \(t1\)\s+\$0\.25$/)
  })

  // The Flows page test reads the same fixture, so the panel and fl0 scorecard give the same numbers for a version.
  it("gives the Flows page the same recorded numbers it prints", () => {
    const { log, ticketRun, personReview, graphOf } = recorder()
    const verdicts = [
      [1, { review: true, "code-review": true, "gpt-review": true, "browser-review": false }, "CHANGES_REQUESTED"],
      [1, { review: true, "code-review": false, "gpt-review": true, "browser-review": true }, "APPROVED"],
      [2, { review: true, "code-review": true, "gpt-review": false, "browser-review": true }, "APPROVED"],
      [2, { review: false, "code-review": false, "gpt-review": true, "browser-review": true }, "CHANGES_REQUESTED"],
      [2, { review: true, "code-review": false, "gpt-review": true, "browser-review": true }, "CHANGES_REQUESTED"],
      [2, { review: true, "code-review": true, "gpt-review": true, "browser-review": false }, "APPROVED"],
      [2, { review: true, "code-review": true, "gpt-review": false, "browser-review": true }, "APPROVED"],
      [2, { review: false, "code-review": false, "gpt-review": true }, "CHANGES_REQUESTED"],
    ] as const
    for (const [i, [version, given, state]] of verdicts.entries()) {
      ticketRun(i + 1, given, { version })
      personReview(i + 1, state)
    }
    const reviewers = reviewersOf(log, "ticket-to-pr", { graphOf })
    const recorded = { reviewers, lines: formatReviewers(reviewers) }
    const fixture = new URL("../../web/src/components/ReviewerBars.fixture.json", import.meta.url)

    expect(recorded).toEqual(JSON.parse(readFileSync(fixture, "utf8")))
  })

  it("prints nothing when no agent gave a verdict", () => {
    expect(formatReviewers([])).toEqual([])
  })
})
