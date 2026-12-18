import { readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { adapters } from "./adapters.ts"
import { describeFlows, describeTrigger, FlowFolder, type FlowEntry } from "./flows.ts"
import { flowsDir } from "./paths.ts"

type Trigger = Extract<Flow["nodes"][number], { type: "trigger" }>

const trigger = (fields: Partial<Trigger>): Trigger =>
  ({ id: "start", label: "Start", x: 0, y: 0, join: "any", type: "trigger", source: "manual", config: {}, ...fields })

describe("flows/", () => {
  it("every flow names adapters, ops and triggers that exist, with args they accept", async () => {
    const entries = await new FlowFolder(flowsDir, undefined, adapters).list()

    expect(entries.flatMap(e => (e.ok ? [] : e.issues.map(i => `${e.id} ${i.path}: ${i.message}`)))).toEqual([])
  })

  it("has no Flows yet when its folder doesn't exist", async () => {
    expect(await new FlowFolder(join(tmpdir(), "fl0-no-such-flows-folder")).list()).toEqual([])
  })

  it("describeFlows lists every flow in the folder, none invalid", async () => {
    const lines = describeFlows(await new FlowFolder(flowsDir, undefined, adapters).list())
    const ids = (await readdir(flowsDir)).filter(f => f.endsWith(".json")).map(f => f.replace(/\.json$/, ""))

    for (const id of ids) expect(lines).toContain(id)
    expect(lines.filter(l => l.includes("✗"))).toEqual([])
  })
})

describe("describeTrigger", () => {
  it("names a manual trigger", () => {
    expect(describeTrigger(trigger({ source: "manual" }))).toBe("manual")
  })

  it("gives a cron trigger's expression", () => {
    expect(describeTrigger(trigger({ source: "cron", cron: "0 3 * * *" }))).toBe("cron 0 3 * * *")
  })

  it("gives an adapter trigger's adapter, event and config, keys sorted", () => {
    const node = trigger({ source: "adapter", adapter: "github", event: "issue.labeled", config: { repo: "fl0", label: "bug" } })

    expect(describeTrigger(node)).toBe("adapter github issue.labeled (label=bug, repo=fl0)")
  })

  it("shows a queue trigger's concurrency, defaulting to 1", () => {
    const node = trigger({ source: "adapter", adapter: "itsaplan", event: "issue.queue", config: { project: "FL0" } })

    expect(describeTrigger(node, adapters)).toBe("adapter itsaplan issue.queue (concurrency=1, project=FL0)")
    expect(describeTrigger({ ...node, config: { project: "FL0", concurrency: "3" } }, adapters))
      .toBe("adapter itsaplan issue.queue (concurrency=3, project=FL0)")
  })

  it("leaves out the parentheses when an adapter trigger has no config", () => {
    expect(describeTrigger(trigger({ source: "adapter", adapter: "github", event: "issue.labeled" }))).toBe("adapter github issue.labeled")
  })
})

describe("describeFlows", () => {
  const flow = (nodes: Trigger[]): Flow =>
    ({ id: "two", name: "Two", version: 1, policy: { budgetUsd: 1, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] }, workspace: { type: "shared" }, nodes, edges: [] })

  it("puts one indented line under a flow for each trigger", () => {
    const entries: FlowEntry[] = [
      { id: "two", file: "two.json", ok: true, flow: flow([trigger({ id: "a" }), trigger({ id: "b", source: "cron", cron: "0 3 * * *" })]) },
    ]

    expect(describeFlows(entries)).toEqual(["two", "  manual", "  cron 0 3 * * *"])
  })

  it("marks an invalid flow instead of hiding it", () => {
    const entries: FlowEntry[] = [{ id: "broken", file: "broken.json", ok: false, issues: [{ path: "", message: "bad" }] }]

    expect(describeFlows(entries)).toEqual(["broken", "  ✗ not valid; see pnpm fl0 validate"])
  })
})
