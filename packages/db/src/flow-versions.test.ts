import { Flow } from "@fl0/graph"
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
})
