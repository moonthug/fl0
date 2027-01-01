import { describe, expect, it } from "vitest"
import { MemoryEventLog } from "./events.ts"

describe("MemoryEventLog", () => {
  it("reads only a Run's Events after a seq, oldest first", () => {
    const log = new MemoryEventLog()
    log.append({ kind: "run.started", runId: "r1", flowId: "f", flowVersion: 1, trigger: {} })
    log.append({ kind: "node.started", runId: "r2", nodeId: "other" })
    log.append({ kind: "node.started", runId: "r1", nodeId: "a" })
    log.append({ kind: "node.started", runId: "r1", nodeId: "b" })

    expect(log.read("r1", 1).map(e => e.seq)).toEqual([3, 4])
    expect(log.read("r1", 4)).toEqual([])
    expect(log.read("r1").map(e => e.seq)).toEqual([1, 3, 4])
  })
})
