import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FLOW_FORMAT, type Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { adapters } from "./adapters.ts"
import { outputCatalog } from "./catalog.ts"
import { describeFlows, describeTrigger, FlowFolder, type FlowEntry } from "./flows.ts"
import { flowsDir } from "./paths.ts"

type Trigger = Extract<Flow["nodes"][number], { type: "trigger" }>

const trigger = (fields: Partial<Trigger>): Trigger =>
  ({ id: "start", label: "Start", x: 0, y: 0, join: "any", type: "trigger", source: "manual", config: {}, ...fields })

describe("flows/", () => {
  it("every flow names adapters, ops and triggers that exist, with args they accept, and reads only fields its sources declare", async () => {
    const entries = await new FlowFolder(flowsDir, undefined, adapters, outputCatalog(adapters)).list()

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

  it("Ticket to PR builds a stacked ticket on its blocker's branch, and pr-publish opens its PR against it", async () => {
    const read = async (id: string) => JSON.parse(await readFile(join(flowsDir, `${id}.json`), "utf8")) as Flow
    const [ticketToPr, prPublish] = await Promise.all([read("fl0-ticket-to-pr"), read("pr-publish")])
    const node = (flow: Flow, pick: (n: Flow["nodes"][number]) => boolean) => flow.nodes.find(pick) as Record<string, unknown> | undefined

    expect(ticketToPr.workspace).toMatchObject({ type: "worktree", base: "{{trigger.stacksOn.branch}}" })
    expect(node(ticketToPr, n => n.type === "subflow" && "flow" in n && n.flow === "pr-publish")?.input).toMatchObject({ base: "{{trigger.stacksOn.branch}}" })
    const start = node(prPublish, n => n.type === "trigger") as { inputs?: { key: string; required?: boolean }[] } | undefined
    expect(start?.inputs?.find(i => i.key === "base")).toMatchObject({ required: false })
    expect(node(prPublish, n => "op" in n && n.op === "openPullRequest")?.args).toMatchObject({ base: "{{trigger.base}}" })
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

  it("says when fl0 switched a Flow off for failing, and which Runs failed", () => {
    const entries: FlowEntry[] = [{ id: "two", file: "two.json", ok: true, flow: flow([trigger({ id: "a" })]) }]
    const paused = { enabled: false, by: "fl0 (2 failed Runs in a row)", at: "2026-01-01T00:00:00Z", runIds: ["run-a", "run-b"] }

    expect(describeFlows(entries, undefined, () => paused)[0]).toBe("two  off — fl0 (2 failed Runs in a row): run-a, run-b")
    expect(describeFlows(entries, undefined, () => ({ enabled: false, by: "alice", at: null }))[0]).toBe("two  off")
  })

  it("marks an invalid flow instead of hiding it", () => {
    const entries: FlowEntry[] = [{ id: "broken", file: "broken.json", ok: false, issues: [{ path: "", message: "bad" }] }]

    expect(describeFlows(entries)).toEqual(["broken", "  ✗ not valid; see pnpm fl0 validate"])
  })
})

describe("a Flow file in an older format", () => {
  // Format 1 as fl0 wrote it: no `format`, a human node's one `channel`, and edges that say `on` rather than a port.
  const old = {
    id: "old",
    name: "Old",
    version: 4,
    policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Go", source: "manual", x: 0, y: 0 },
      { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ok?", timeoutMin: 5, x: 0, y: 0 },
      { id: "done", type: "end", label: "Done", x: 0, y: 0 },
    ],
    edges: [
      { id: "s-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } },
      { id: "ask-done", from: { node: "ask", port: "answered" }, to: { node: "done", port: "in" } },
      { id: "ask-late", from: { node: "ask", port: "timeout" }, to: { node: "done", port: "in" } },
    ],
  }
  const folderWith = async (flow: unknown) => {
    const dir = await mkdtemp(join(tmpdir(), "fl0-format-"))
    const text = `${JSON.stringify(flow, null, 2)}\n`
    await writeFile(join(dir, "old.json"), text)

    return { folder: new FlowFolder(dir), file: join(dir, "old.json"), text }
  }

  it("loads as a valid current Flow, leaving the file as it was", async () => {
    const { folder, file, text } = await folderWith(old)

    const entry = await folder.get("old")

    expect(entry).toMatchObject({ ok: true, flow: { format: FLOW_FORMAT, version: 4 } })
    expect(entry?.ok && entry.flow.nodes[1]).toMatchObject({ channels: [{ type: "ui" }] })
    expect(entry?.ok && entry.flow.edges.map(e => e.from.port)).toEqual(["out", "answered", "timeout"])
    expect(await readFile(file, "utf8")).toBe(text)
  })

  it("is written in the current format by its next save", async () => {
    const { folder, file } = await folderWith(old)
    const entry = await folder.get("old")

    expect(await folder.save("old", entry?.ok && entry.flow)).toMatchObject({ ok: true, flow: { format: FLOW_FORMAT, version: 5 } })

    const saved = JSON.parse(await readFile(file, "utf8")) as { format: number; edges: { from: { port: string } }[] }
    expect(saved.format).toBe(FLOW_FORMAT)
    expect(saved.edges.map(e => e.from.port)).toEqual(["out", "answered", "timeout"])
  })

  it("is refused when it is from a newer format, saying to update fl0", async () => {
    const { folder, file, text } = await folderWith({ ...old, format: FLOW_FORMAT + 1 })

    expect(await folder.get("old")).toMatchObject({ ok: false, issues: [{ path: "format", message: expect.stringMatching(/update fl0/) }] })
    expect(await folder.save("old", { ...old, format: FLOW_FORMAT + 1 })).toMatchObject({ ok: false, reason: "invalid", issues: [{ path: "format" }] })
    expect(await readFile(file, "utf8")).toBe(text)
  })
})

describe("a subflow Node in the folder", () => {
  it("is warned about when its input leaves out a required input its child declares", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fl0-child-inputs-"))
    const end = { id: "end", type: "end", label: "End", x: 0, y: 0 }
    await writeFile(join(dir, "child.json"), JSON.stringify({
      id: "child", name: "Child", version: 1, policy: { budgetUsd: 1 },
      nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0, inputs: [{ key: "number", type: "number", required: true }] }, end],
      edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "end", port: "in" } }],
    }))
    await writeFile(join(dir, "parent.json"), JSON.stringify({
      id: "parent", name: "Parent", version: 1, policy: { budgetUsd: 1 },
      nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 }, { id: "sub", type: "subflow", label: "Sub", flow: "child", input: {}, x: 0, y: 0 }, end],
      edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "sub", port: "in" } }, { id: "b", from: { node: "sub", port: "out" }, to: { node: "end", port: "in" } }],
    }))

    const parent = await new FlowFolder(dir).get("parent")
    expect(parent?.ok && parent.warnings).toEqual([{ path: "nodes.sub.input", message: "sub: child needs input number" }])
  })
})
