import { FLOW_FORMAT, Flow } from "@fl0/graph"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { FlowVersions } from "./flow-versions.ts"
import { flows, runFlows } from "./schema.ts"

const flow = (version: number, name = "Demo") =>
  Flow.parse({ id: "demo", name, version, policy: { budgetUsd: 1 }, nodes: [{ id: "start", type: "trigger", label: "Go", source: "manual", x: 0, y: 0 }], edges: [] })

const run = { source: "run" } as const

describe("FlowVersions", () => {
  it("keeps every saved version of a flow, newest first, with its graph", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.record(flow(1), run)
    versions.record(flow(2, "Renamed"), run)
    versions.record({ ...flow(1), id: "other" }, run)

    expect(versions.list("demo").map(v => v.version)).toEqual([2, 1])
    expect(versions.get("demo", 2)?.flow.name).toBe("Renamed")
    expect(versions.get("demo", 3)).toBeUndefined()
  })

  it("reads a version saved before human nodes took several channels in today's shape", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    const old = { ...flow(1), format: undefined, nodes: [...flow(1).nodes, { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ok?", timeoutMin: 5, x: 0, y: 0 }] }
    versions.record(old as unknown as Flow, run)

    expect(versions.get("demo", 1)?.flow.nodes[1]).toMatchObject({ channels: [{ type: "ui" }] })
    expect(versions.list("demo")[0]?.flow.nodes[1]).not.toHaveProperty("channel")
  })

  it("records a version once, however often a run starts on it", () => {
    const versions = new FlowVersions(openDb(":memory:"))

    expect(versions.recordOnce(flow(1), run).flow).toEqual(flow(1))
    versions.recordOnce(flow(1), run)

    expect(versions.list("demo")).toHaveLength(1)
  })

  it("records a version once when two processes record it on the same fl0.db", () => {
    const path = join(mkdtempSync(join(tmpdir(), "fl0-versions-")), "fl0.db")
    const a = new FlowVersions(openDb(path))
    const b = new FlowVersions(openDb(path))

    a.recordOnce(flow(1), run)
    expect(b.recordOnce(flow(1), run).flow).toEqual(flow(1))

    expect(a.list("demo")).toHaveLength(1)
  })

  it("keeps the first graph recorded for a version, and a run's own graph beside it", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.recordOnce(flow(1), run)

    // The file was edited without raising its version.
    expect(versions.recordOnce(flow(1, "Edited"), run).flow.name).toBe("Demo")
    versions.pinRun("run-2", flow(1, "Edited"))

    expect(versions.get("demo", 1)?.flow.name).toBe("Demo")
    expect(versions.forRun("run-2")?.name).toBe("Edited")
    expect(versions.forRun("run-1")).toBeUndefined()
  })

  it("keeps the first graph when the canvas saves a version a run already recorded", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.recordOnce(flow(1), run)

    versions.record(flow(1, "Saved"), { source: "canvas" })

    expect(versions.list("demo").map(v => v.flow.name)).toEqual(["Demo"])
  })

  it("records who saved a version, why, and what it was saved from", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    const origin = { source: "canvas", by: "dev", note: "Review loop gives up after 3 rounds", parentVersion: 1 } as const

    expect(versions.record({ ...flow(2), id: "bug-fix" }, origin)).toMatchObject(origin)

    expect(versions.get("bug-fix", 2)).toMatchObject(origin)
    expect(versions.list("bug-fix")[0]).toMatchObject(origin)
  })

  it("reads an origin's missing parts as null", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.recordOnce({ ...flow(1), id: "bug-fix" }, { source: "run" })

    expect(versions.get("bug-fix", 1)).toMatchObject({ source: "run", by: null, note: null, parentVersion: null })
  })

  describe("a graph stored in an older format", () => {
    const at = { x: 0, y: 0 }
    // Format 1: no `format`, and an edge that says `on` rather than a port.
    const old = {
      id: "demo",
      name: "Demo",
      version: 1,
      policy: { budgetUsd: 1 },
      nodes: [{ id: "start", type: "trigger", label: "Go", source: "manual", ...at }, { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ok?", timeoutMin: 5, ...at }, { id: "done", type: "end", label: "Done", ...at }],
      edges: [{ id: "s-ask", from: "start", to: "ask" }, { id: "ask-done", from: "ask", to: "done" }, { id: "ask-late", from: "ask", to: "done", on: "timeout" }],
    }

    it("reads in the current format from the history and from a run's own graph, with the rows left as stored", () => {
      const db = openDb(":memory:")
      const versions = new FlowVersions(db)
      versions.record(old as unknown as Flow, run)
      versions.pinRun("run-1", old as unknown as Flow)

      for (const read of [versions.get("demo", 1)?.flow, versions.list("demo")[0]?.flow, versions.forRun("run-1")]) {
        expect(read).toMatchObject({ format: FLOW_FORMAT })
        expect(read?.edges.map(e => e.port)).toEqual(["out", "answered", "timeout"])
      }
      expect(db.select().from(flows).get()?.graph).toEqual(old)
      expect(db.select().from(runFlows).get()?.graph).toEqual(old)
    })

    it("returns a graph from a newer format as stored, for the engine to refuse", () => {
      const versions = new FlowVersions(openDb(":memory:"))
      versions.record({ ...old, format: FLOW_FORMAT + 1 } as unknown as Flow, run)

      expect(versions.get("demo", 1)?.flow).toEqual({ ...old, format: FLOW_FORMAT + 1 })
    })
  })
})
