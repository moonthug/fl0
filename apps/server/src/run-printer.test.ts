import type { RunEvent, Stamped } from "@fl0/engine"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { printEvent } from "./run-printer.ts"

let seq = 0
const at = (event: RunEvent, sec: number): Stamped => ({ ...event, seq: ++seq, at: new Date(Date.UTC(2026, 0, 1, 0, 0, sec)).toISOString() })

describe("printEvent", () => {
  let lines: string[]

  beforeEach(() => {
    lines = []
    vi.spyOn(console, "log").mockImplementation((line: string) => { lines.push(line) })
  })

  afterEach(() => vi.restoreAllMocks())

  it("says how far a finished run went over its budget", () => {
    printEvent(at({ kind: "run.finished", runId: "r", status: "succeeded", overspentUsd: 3 }, 0))

    expect(lines).toEqual(["succeeded, over budget by $3.00"])
  })

  it("says what limits a Run was given, and who gave them", () => {
    printEvent(at({ kind: "run.limits", runId: "r", budgetUsd: 40, nodes: { build: { budgetUsd: 8, maxAttempts: 5 }, check: { maxAttempts: 3 } }, by: "alex" }, 0))
    printEvent(at({ kind: "run.limits", runId: "r", nodes: { build: { budgetUsd: 2.5 } }, by: "sam" }, 1))

    expect(lines).toEqual([
      "  limits by alex: run budget $40; build budget $8, 5 attempts; check 3 attempts",
      "  limits by sam: build budget $2.5",
    ])
  })

  it("says when a node that met a usage limit goes on, and that it is the same attempt", () => {
    const until = new Date(2026, 0, 1, 14, 30).toISOString()
    vi.useFakeTimers({ now: new Date(2026, 0, 1, 12), toFake: ["Date"] })
    printEvent(at({ kind: "node.retrying", runId: "r", nodeId: "plan", attempt: 2, cause: "agent:usage_limit", delaySec: 9000, reason: "limit hit", until, provider: "claude" }, 0))
    printEvent(at({ kind: "run.waiting", runId: "r", nodeIds: ["plan"], until }, 0))
    printEvent(at({ kind: "run.resumed", runId: "r" }, 1))
    printEvent(at({ kind: "node.started", runId: "r", nodeId: "plan" }, 1))
    vi.useRealTimers()

    const time = new Date(until).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    expect(lines).toEqual([`  ⏸ plan [agent:usage_limit] limit hit; goes on at ${time}`, `  … waiting on plan until ${time}`, "  ▶ plan (attempt 2)"])
  })

  it("says why a node is retried, and times the node from its first attempt", () => {
    const runId = "r"
    printEvent(at({ kind: "node.started", runId, nodeId: "build" }, 0))
    printEvent(at({ kind: "node.retrying", runId, nodeId: "build", attempt: 1, cause: "agent:error_during_execution", delaySec: 5, reason: "boom", costUsd: 0.4 }, 10))
    printEvent(at({ kind: "node.started", runId, nodeId: "build" }, 15))
    printEvent(at({ kind: "node.finished", runId, nodeId: "build", output: {}, costUsd: 0.6 }, 20))

    expect(lines).toEqual([
      "  ▶ build",
      "  ↻ build [agent:error_during_execution] attempt 1 failed: boom $0.40; retrying in 5s",
      "  ▶ build (attempt 2)",
      "  ✓ build $0.60 20.0s",
    ])
  })

  it("says where an answer came from, and which channel couldn't ask", () => {
    printEvent(at({ kind: "node.answered", runId: "r", nodeId: "ask", answer: "yes", channel: "rocketchat", by: "alex" }, 0))
    printEvent(at({ kind: "node.answered", runId: "r", nodeId: "ask", answer: "yes" }, 0))
    printEvent(at({ kind: "node.answered", runId: "r", nodeId: "ask", answer: { env: "prod", note: "x" }, channel: "ui", by: "canvas" }, 0))
    printEvent(at({ kind: "channel.failed", runId: "r", nodeId: "ask", channel: "rocketchat", reason: "offline" }, 0))

    expect(lines).toEqual([
      "  ✎ ask answered on rocketchat by alex: yes",
      "  ✎ ask answered: yes",
      '  ✎ ask answered on ui by canvas: {"env":"prod","note":"x"}',
      "  ⚠ ask can't use rocketchat: offline",
    ])
  })

  it("says which commit a worktree started from, and when it couldn't fetch it fresh", () => {
    const workspace = { type: "worktree" as const, path: "/w/fl0-1", branch: "fl0/fl0-1", base: "abc1234def", baseRef: "origin/main", baseCommit: "abc1234def" }
    printEvent(at({ kind: "workspace.opened", runId: "r", workspace }, 0))
    printEvent(at({ kind: "workspace.opened", runId: "r", workspace: { ...workspace, fetchError: "could not resolve host" } }, 0))

    expect(lines).toEqual([
      "  ⎇ fl0/fl0-1 in /w/fl0-1 from origin/main @ abc1234",
      "  ⎇ fl0/fl0-1 in /w/fl0-1 from origin/main @ abc1234",
      "  ⚠ couldn't fetch origin/main, started from the last fetched origin/main: could not resolve host",
    ])
  })

  it("prints a worktree opened before runs recorded their base commit, as fl0 watch replays it", () => {
    const old = { type: "worktree", path: "/w/fl0-1", branch: "fl0/fl0-1", base: "abc1234def" } as unknown as Extract<RunEvent, { kind: "workspace.opened" }>["workspace"]
    printEvent(at({ kind: "workspace.opened", runId: "r", workspace: old }, 0))

    expect(lines).toEqual(["  ⎇ fl0/fl0-1 in /w/fl0-1"])
  })
})
