import { Flow } from "@fl0/graph"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { FlowVersions } from "./flow-versions.ts"

const flow = (version: number, name = "Demo") =>
  Flow.parse({ id: "demo", name, version, policy: { budgetUsd: 1 }, nodes: [{ id: "start", type: "trigger", label: "Go", source: "manual", x: 0, y: 0 }], edges: [] })

describe("FlowVersions", () => {
  it("keeps every saved version of a flow, newest first, with its graph", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.record(flow(1))
    versions.record(flow(2, "Renamed"))
    versions.record({ ...flow(1), id: "other" })

    expect(versions.list("demo").map(v => v.version)).toEqual([2, 1])
    expect(versions.get("demo", 2)?.flow.name).toBe("Renamed")
    expect(versions.get("demo", 3)).toBeUndefined()
  })

  it("reads a version saved before human nodes took several channels in today's shape", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    const old = { ...flow(1), nodes: [...flow(1).nodes, { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ok?", timeoutMin: 5, x: 0, y: 0 }] }
    versions.record(old as unknown as Flow)

    expect(versions.get("demo", 1)?.flow.nodes[1]).toMatchObject({ channels: [{ type: "ui" }] })
    expect(versions.list("demo")[0]?.flow.nodes[1]).not.toHaveProperty("channel")
  })

  it("records a version once, however often a run starts on it", () => {
    const versions = new FlowVersions(openDb(":memory:"))

    expect(versions.recordOnce(flow(1)).flow).toEqual(flow(1))
    versions.recordOnce(flow(1))

    expect(versions.list("demo")).toHaveLength(1)
  })

  it("records a version once when two processes record it on the same fl0.db", () => {
    const path = join(mkdtempSync(join(tmpdir(), "fl0-versions-")), "fl0.db")
    const a = new FlowVersions(openDb(path))
    const b = new FlowVersions(openDb(path))

    a.recordOnce(flow(1))
    expect(b.recordOnce(flow(1)).flow).toEqual(flow(1))

    expect(a.list("demo")).toHaveLength(1)
  })

  it("keeps the first graph recorded for a version, and a run's own graph beside it", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.recordOnce(flow(1))

    // The file was edited without raising its version.
    expect(versions.recordOnce(flow(1, "Edited")).flow.name).toBe("Demo")
    versions.pinRun("run-2", flow(1, "Edited"))

    expect(versions.get("demo", 1)?.flow.name).toBe("Demo")
    expect(versions.forRun("run-2")?.name).toBe("Edited")
    expect(versions.forRun("run-1")).toBeUndefined()
  })

  it("keeps the first graph when the canvas saves a version a run already recorded", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.recordOnce(flow(1))

    versions.record(flow(1, "Saved"))

    expect(versions.list("demo").map(v => v.flow.name)).toEqual(["Demo"])
  })
})
