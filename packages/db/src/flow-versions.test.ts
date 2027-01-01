import { FLOW_FORMAT, Flow } from "@fl0/graph"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { FlowVersions, flowHash } from "./flow-versions.ts"
import { flows, runFlows } from "./schema.ts"

const flow = (version: number, name = "Demo") =>
  Flow.parse({ id: "demo", name, version, policy: { budgetUsd: 1 }, nodes: [{ id: "start", type: "trigger", label: "Go", source: "manual", x: 0, y: 0 }], edges: [] })

const run = { source: "run" } as const

describe("flowHash", () => {
  it("is 12 hex characters, the same for one graph under two versions, and another for another graph", () => {
    expect(flowHash(flow(14))).toMatch(/^[0-9a-f]{12}$/)
    expect(flowHash(flow(15))).toBe(flowHash(flow(14)))
    expect(flowHash(flow(14, "Renamed"))).not.toBe(flowHash(flow(14)))
  })
})

describe("FlowVersions", () => {
  it("keeps every seen version of a flow, newest first, with its graph and hash", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.see(flow(1), run)
    versions.see(flow(2, "Renamed"), run)
    versions.see({ ...flow(1), id: "other" }, run)

    expect(versions.list("demo").map(v => [v.version, v.hash])).toEqual([[2, flowHash(flow(2, "Renamed"))], [1, flowHash(flow(1))]])
    expect(versions.get("demo", 2)?.flow.name).toBe("Renamed")
    expect(versions.get("demo", 3)).toBeUndefined()
  })

  it("reads a version saved before human nodes took several channels in today's shape", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    const old = { ...flow(1), format: undefined, nodes: [...flow(1).nodes, { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ok?", timeoutMin: 5, x: 0, y: 0 }] }
    versions.see(old as unknown as Flow, run)

    expect(versions.get("demo", 1)?.flow.nodes[1]).toMatchObject({ channels: [{ type: "ui" }] })
    expect(versions.list("demo")[0]?.flow.nodes[1]).not.toHaveProperty("channel")
  })

  it("stores the time and commit a version was saved at when given them", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    const seen = versions.see(flow(1), { source: "git", commit: "a1b2c3d4e5f6", savedAt: "2026-01-02T03:04:05.000Z", note: "Add demo" })

    expect(seen).toMatchObject({ source: "git", commit: "a1b2c3d4e5f6", savedAt: "2026-01-02T03:04:05.000Z", note: "Add demo", by: null })
    expect(versions.list("demo")[0]?.commit).toBe("a1b2c3d4e5f6")
    expect(versions.see(flow(2), run).commit).toBeNull()
  })

  it("records a graph once, however often it is seen", () => {
    const versions = new FlowVersions(openDb(":memory:"))

    expect(versions.see(flow(1), run).flow).toEqual(flow(1))
    versions.see(flow(1), { source: "file" })

    expect(versions.list("demo")).toMatchObject([{ source: "run" }])
  })

  it("records a graph once when two processes see it on the same fl0.db", () => {
    const path = join(mkdtempSync(join(tmpdir(), "fl0-versions-")), "fl0.db")
    const a = new FlowVersions(openDb(path))
    const b = new FlowVersions(openDb(path))

    a.see(flow(1), run)
    expect(b.see(flow(1), run).flow).toEqual(flow(1))

    expect(a.list("demo")).toHaveLength(1)
  })

  it("keeps two graphs seen under one version, and finds each by its hash", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.see(flow(1), run)

    // The file was edited without raising its version.
    const edited = versions.see(flow(1, "Edited"), { source: "file" })

    expect(edited).toMatchObject({ version: 1, source: "file", hash: flowHash(flow(1, "Edited")) })
    expect(versions.list("demo").map(v => v.flow.name).sort()).toEqual(["Demo", "Edited"])
    expect(versions.get("demo", 1, flowHash(flow(1, "Edited")))?.flow.name).toBe("Edited")
    expect(versions.get("demo", 1, flowHash(flow(1)))?.flow.name).toBe("Demo")
    expect(versions.get("demo", 1, "000000000000")).toBeUndefined()
  })

  it("gives the first graph seen for a version when asked without a hash", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.see(flow(1), run)
    versions.see(flow(1, "Saved"), { source: "canvas" })

    expect(versions.get("demo", 1)?.flow.name).toBe("Demo")
  })

  it("still reads a run's own graph, kept before runs named theirs by hash", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.pinRun("run-2", flow(1, "Edited"))

    expect(versions.forRun("run-2")?.name).toBe("Edited")
    expect(versions.forRun("run-1")).toBeUndefined()
  })

  it("records who saved a version, why, and what it was saved from", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    const origin = { source: "canvas", by: "dev", note: "Review loop gives up after 3 rounds", parentVersion: 1, parentHash: flowHash(flow(1)) } as const

    expect(versions.see({ ...flow(2), id: "bug-fix" }, origin)).toMatchObject(origin)

    expect(versions.get("bug-fix", 2)).toMatchObject(origin)
    expect(versions.list("bug-fix")[0]).toMatchObject(origin)
  })

  it("records the other Flow a version was copied from", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    const origin = { source: "restore", parentId: "bug-fix", parentVersion: 2, parentHash: flowHash(flow(2)) } as const

    expect(versions.see({ ...flow(1), id: "bug-fix-strict" }, origin)).toMatchObject(origin)
    expect(versions.list("bug-fix-strict")[0]).toMatchObject(origin)
  })

  it("reads an origin's missing parts as null", () => {
    const versions = new FlowVersions(openDb(":memory:"))
    versions.see({ ...flow(1), id: "bug-fix" }, { source: "run" })

    expect(versions.get("bug-fix", 1)).toMatchObject({ source: "run", by: null, note: null, parentId: null, parentVersion: null, parentHash: null })
  })

  describe("a row written before graphs were hashed", () => {
    const legacy = (db: ReturnType<typeof openDb>, graph: unknown = flow(1)) =>
      db.insert(flows).values({ id: "demo", version: 1, graph, savedAt: "2026-01-01T00:00:00.000Z" }).run()
    const rawGraph = (db: ReturnType<typeof openDb>) => db.$client.prepare("SELECT graph FROM flows").pluck().all()

    it("is read with its hash filled, written once into that column, and its graph left as stored", () => {
      const db = openDb(":memory:")
      legacy(db)
      const before = rawGraph(db)
      const versions = new FlowVersions(db)

      expect(versions.list("demo")).toMatchObject([{ version: 1, hash: flowHash(flow(1)) }])
      expect(db.select().from(flows).get()?.hash).toBe(flowHash(flow(1)))
      expect(rawGraph(db)).toEqual(before)
      expect(versions.get("demo", 1, flowHash(flow(1)))?.flow).toEqual(flow(1))
    })

    it("isn't recorded again when its graph is seen", () => {
      const db = openDb(":memory:")
      legacy(db)

      expect(new FlowVersions(db).see(flow(1), { source: "file" })).toMatchObject({ savedAt: "2026-01-01T00:00:00.000Z", hash: flowHash(flow(1)) })
      expect(db.select().from(flows).all()).toHaveLength(1)
    })

    it("is still read when a row with its (id, version, hash) was written before it got its hash", () => {
      const db = openDb(":memory:")
      legacy(db)
      db.insert(flows).values({ id: "demo", version: 1, graph: flow(1), hash: flowHash(flow(1)), savedAt: "2026-02-01T00:00:00.000Z" }).run()

      expect(new FlowVersions(db).list("demo")).toMatchObject([
        { version: 1, hash: flowHash(flow(1)) },
        { version: 1, hash: flowHash(flow(1)) },
      ])
    })

    it("keeps a null hash, and stays listed, when its graph no longer parses", () => {
      const db = openDb(":memory:")
      legacy(db, { ...flow(1), format: 999 })

      expect(new FlowVersions(db).list("demo")).toMatchObject([{ version: 1, hash: null }])
      expect(db.select().from(flows).get()?.hash).toBeNull()
    })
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
      edges: [{ id: "s-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } }, { id: "ask-done", from: { node: "ask", port: "answered" }, to: { node: "done", port: "in" } }, { id: "ask-late", from: { node: "ask", port: "timeout" }, to: { node: "done", port: "in" } }],
    }

    it("reads in the current format from the history and from a run's own graph, with the rows left as stored", () => {
      const db = openDb(":memory:")
      const versions = new FlowVersions(db)
      versions.see(old as unknown as Flow, run)
      versions.pinRun("run-1", old as unknown as Flow)

      for (const read of [versions.get("demo", 1)?.flow, versions.list("demo")[0]?.flow, versions.forRun("run-1")]) {
        expect(read).toMatchObject({ format: FLOW_FORMAT })
        expect(read?.edges.map(e => e.from.port)).toEqual(["out", "answered", "timeout"])
      }
      expect(db.select().from(flows).get()?.graph).toEqual(old)
      expect(db.select().from(runFlows).get()?.graph).toEqual(old)
    })

    it("returns a graph from a newer format as stored, for the engine to refuse", () => {
      const versions = new FlowVersions(openDb(":memory:"))
      versions.see({ ...old, format: FLOW_FORMAT + 1 } as unknown as Flow, run)

      expect(versions.get("demo", 1)?.flow).toEqual({ ...old, format: FLOW_FORMAT + 1 })
    })
  })
})
