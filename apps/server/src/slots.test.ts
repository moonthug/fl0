import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { slotsInUse } from "./slots.ts"

const at = { x: 0, y: 0 }
const flow = Flow.parse({
  id: "pair",
  name: "Pair",
  version: 1,
  policy: { budgetUsd: 5 },
  nodes: [{ type: "trigger", id: "start", label: "Start", source: "manual", ...at }, ...["a", "b", "c"].map(id => ({ type: "agent", id, label: id, prompt: "go", output: {}, ...at })), { type: "script", id: "s", label: "S", cmd: ["true"], ...at }],
  edges: [],
})

describe("the folder's agent slots, as the Flows page shows them", () => {
  it("counts the agent Nodes running in every unfinished Run, whichever process drives it, and names those queued", () => {
    const db = openDb(join(mkdtempSync(join(tmpdir(), "fl0-slots-")), "fl0.db"))
    const log = new SqliteEventLog(db)
    const versions = new FlowVersions(db)
    const runId = "run-1"
    log.append({ kind: "run.started", runId, flowId: "pair", flowVersion: 1, trigger: {} })
    versions.pinRun(runId, flow)
    log.append({ kind: "node.started", runId, nodeId: "s" })
    log.append({ kind: "node.started", runId, nodeId: "a" })
    log.append({ kind: "node.started", runId, nodeId: "b" })
    // Waiting for a usage limit's reset, d holds no slot.
    log.append({ kind: "node.started", runId, nodeId: "d" })
    log.append({ kind: "node.retrying", runId, nodeId: "d", attempt: 1, cause: "agent:usage_limit", delaySec: 60, reason: "limit", until: "2030-01-01T00:00:00.000Z", provider: "claude" })
    log.append({ kind: "node.queued", runId, nodeId: "c", provider: "claude", holders: [] })

    expect(slotsInUse({ log, versions }, { max: 2, claude: 2 })).toEqual({
      inUse: 2,
      max: 2,
      byProvider: { claude: { inUse: 2, max: 2 } },
      holders: [{ runId, flowId: "pair", nodeId: "a", provider: "claude" }, { runId, flowId: "pair", nodeId: "b", provider: "claude" }],
      queued: [{ runId, flowId: "pair", nodeId: "c", provider: "claude" }],
    })
  })
})
