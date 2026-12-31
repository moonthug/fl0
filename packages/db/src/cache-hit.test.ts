import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { SqliteEventLog } from "./event-log.ts"

describe("SqliteEventLog.cacheHit", () => {
  const query = { runId: "r3", flowId: "f", flowVersion: 1, nodeId: "gate", cacheKey: "k" }

  it("finds the newest attempt with the key in a Run of the same Flow version, never a reused one", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId: "r1", flowId: "f", flowVersion: 1, trigger: {} })
    log.append({ kind: "run.started", runId: "r2", flowId: "f", flowVersion: 2, trigger: {} })
    const first = log.append({ kind: "node.finished", runId: "r1", nodeId: "gate", output: { exitCode: 0 }, costUsd: 0, port: "pass", cacheKey: "k" })
    log.append({ kind: "node.finished", runId: "r1", nodeId: "gate", output: { exitCode: 0 }, costUsd: 0, port: "pass", cacheKey: "k", cached: { runId: "r1", seq: first.seq } })
    log.append({ kind: "node.finished", runId: "r2", nodeId: "gate", output: { exitCode: 1 }, costUsd: 0, port: "fail", cacheKey: "k" })

    expect(log.cacheHit(query)?.seq).toBe(first.seq)
    expect(log.cacheHit({ ...query, cacheKey: "other" })).toBeUndefined()
    expect(log.cacheHit({ ...query, flowVersion: 3 })).toBeUndefined()
  })
})
