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
})
