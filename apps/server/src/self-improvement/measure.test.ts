import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createItsaplan } from "@fl0/adapters"
import { fakePlan } from "@fl0/adapters/testing"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, type Executor, type NodeResult, StoreExecutor, type Workspaces, basicExecutors, channelRegistry } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { afterEach, describe, expect, it } from "vitest"
import { outputCatalog } from "../catalog.ts"
import { flowEntries } from "../cli/context.ts"
import { createFl0 } from "../fl0-adapter/index.ts"
import { FlowSwitch } from "../flow-switch.ts"
import { FlowFolder, formatFlow } from "../flows.ts"

const file = fileURLToPath(new URL("./measure.json", import.meta.url))
const NOW = Date.parse("2026-12-21T07:00:00.000Z")
const SUMMARY = "Fewer Runs of widgets fail at build since v4."

const widgets = (version: number) => Flow.parse({
  id: "widgets", name: "Widgets", version, policy: { budgetUsd: 5 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
    { id: "build", type: "script", label: "Build", cmd: ["true"], x: 0, y: version },
    { id: "done", type: "end", label: "Done", x: 0, y: 0 },
  ],
  edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "b-d", from: { node: "build", port: "out" }, to: { node: "done", port: "in" } }],
})

// When each version of widgets was saved: the fake board's tickets are all made and done on 2026-12-01.
const SAVED: Record<number, string> = { 3: "2026-11-01T00:00:00.000Z", 4: "2026-11-20T00:00:00.000Z", 5: "2026-12-10T00:00:00.000Z", 6: "2026-12-15T00:00:00.000Z" }

let dir: string | undefined
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

// kind null leaves the Kind line out, as on tickets made before step 5 ticketed more than code fixes.
const experiment = (more: { kind?: string | null; version?: string } = {}) => [
  "Found by Self Improvement in Flow `widgets`.",
  ...(more.kind === null ? [] : [`**Kind:** ${more.kind ?? "prompt"}`]),
  "**Evidence:** 4 of 10 Runs failed at build on budget spent",
  "**Baseline:** 60% of Runs succeed, at $3.33 a success",
  "**Proposed fix:** Tighten the build prompt",
  ...(more.version ? [`Version: ${more.version}`] : []),
  "Finding `widgets:prompt:build`, confidence 3.",
].join("\n\n")

// The real Flow and store Nodes over a fake board and fl0's own scorecard; the comparing agent is a stand-in.
async function setup() {
  dir = mkdtempSync(join(tmpdir(), "fl0-measure-"))
  writeFileSync(join(dir, "widgets.json"), formatFlow(widgets(6)))
  const db = openDb(":memory:")
  let clock = NOW
  const log = new SqliteEventLog(db, () => new Date(clock))
  const versions = new FlowVersions(db)
  for (const [version, savedAt] of Object.entries(SAVED)) versions.see(widgets(Number(version)), { source: "file", savedAt })
  const fl0 = createFl0({ open: () => ({ log, versions, flows: new FlowFolder(dir!), switches: new FlowSwitch(db) }), now: () => clock, secrets: () => [] })

  let n = 0
  // Finished Runs of one version: so many succeeded, each costing costUsd, or the next of a list.
  const play = (flowVersion: number, runs: number, succeeded: number, cost: number | number[] = 2) => {
    for (let i = 0; i < runs; i++) {
      const runId = `r${n++}`
      log.append({ kind: "run.started", runId, flowId: "widgets", flowVersion, trigger: {} })
      log.append({ kind: "node.finished", runId, nodeId: "build", output: {}, costUsd: typeof cost === "number" ? cost : cost[i]! })
      log.append({ kind: "run.finished", runId, status: i < succeeded ? "succeeded" : "failed" })
      clock += 1000
    }
  }

  const plan = fakePlan()
  plan.add({ title: "Not an experiment", columnId: 103 })
  const adapters = { itsaplan: createItsaplan({ client: async () => plan.client }), fl0 }

  const prompts: string[] = []
  const agent: Executor<"agent"> = {
    run: async (node, ctx): Promise<NodeResult> => {
      prompts.push(renderTemplate(node.prompt, ctx.data))

      return { kind: "finished", output: { summary: SUMMARY }, sessionId: ctx.runId }
    },
  }
  const workspaces: Workspaces = { open: async () => ({ type: "shared", path: process.cwd() }), close: async () => ({ removed: false }) }
  const engine = new Engine({ log, workspaces, channels: channelRegistry(adapters), executors: { ...basicExecutors, agent, store: new StoreExecutor(adapters) } })

  const [entry] = await flowEntries([file])
  if (!entry?.ok) throw new Error(`measure.json isn't valid: ${JSON.stringify(entry)}`)
  const flow = Flow.parse(JSON.parse(JSON.stringify(entry.flow).replaceAll('"project":"FL0"', '"project":"TST"')))

  const seeded = plan.issues.length
  const made = () => plan.issues.slice(seeded).filter(i => i.title.startsWith("Revert"))
  // What fl0 posted on a ticket, oldest first.
  const said = async (key: string) => {
    const issue = plan.issues.find(i => i.identifier === key)!
    const { items } = await plan.client.call("list_issue_activity", { issueId: issue.id, order: "asc" }) as { items: { body: string }[] }
    return items.map(c => c.body)
  }
  const settle = async (version: number) => {
    const rows = log.runs({ flowId: "widgets", flowVersion: version })
    const runId = engine.start(flow, { flow: "widgets", version, runs: rows.length, statuses: {}, avgCostUsd: 2 })
    return { ...(await engine.run(runId)), runId, ended: log.read(runId).filter(e => e.kind === "node.finished").map(e => e.nodeId).at(-1) }
  }
  // `fl0 run self-improvement-measure flow=widgets version=4` gives text.
  const byHand = async (version: number) => engine.run(engine.start(flow, { flow: "widgets", version: String(version) }))

  return { adapters, log, plan, play, prompts, made, said, settle, byHand, flow: entry.flow }
}

describe("self-improvement-measure", () => {
  it("validates with the loader fl0 validate uses, and against the real adapters", async () => {
    const { adapters, flow } = await setup()

    expect(validateFlow(flow, { adapters, outputs: outputCatalog(adapters) })).toMatchObject({ ok: true })
  })

  it("runs when a version settles at 10 Runs and by hand, read-only, within a small budget and one Run at a time", async () => {
    const { flow } = await setup()

    const triggers = flow.nodes.filter(n => n.type === "trigger")
    expect(triggers).toMatchObject([{ source: "adapter", adapter: "fl0", event: "version.settled", config: { runs: "10" } }, { source: "manual" }])
    expect(flow.policy).toMatchObject({ maxAgents: 1, maxRuns: 1 })
    expect(flow.policy.budgetUsd).toBeLessThanOrEqual(2)
    expect(flow.workspace).toMatchObject({ type: "shared" })
    const agents = flow.nodes.filter(n => n.type === "agent")
    expect(agents).toHaveLength(1)
    expect(agents[0]!.type === "agent" && agents[0]!.tools).toEqual([])
  })

  it("comments kept on the ticket naming the version, when it is better on success and cost per success", async () => {
    const { plan, play, prompts, made, said, settle } = await setup()
    const ticket = plan.add({ title: "Tighten the build prompt", columnId: 103, labelIds: [206], description: experiment({ version: "widgets@4" }) })
    play(3, 10, 6)
    play(4, 10, 8)

    expect(await settle(4)).toMatchObject({ status: "succeeded" })
    const comments = await said(ticket.identifier)
    expect(comments).toHaveLength(1)
    expect(comments[0]).toContain("kept")
    expect(comments[0]).toContain("60% → 80%")
    expect(comments[0]).toContain("$3.33 → $2.50")
    expect(comments[0]).toContain(SUMMARY)
    expect(comments[0]).toContain("Measured: widgets@4")
    expect(made()).toEqual([])
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain("60% of Runs succeed, at $3.33 a success")
    expect(prompts[0]).toContain("4 of 10 Runs failed at build")
  })

  for (const [why, succeeded, cost, figure] of [["success fell", 4, 2, "60% → 40%"], ["cost per success rose", 6, 3, "$3.33 → $5.00"]] as const) {
    it(`makes a revert ticket and links it on the experiment, when ${why}`, async () => {
      const { plan, play, made, said, settle } = await setup()
      const ticket = plan.add({ title: "Tighten the build prompt", columnId: 103, labelIds: [206], description: experiment({ version: "widgets@4" }) })
      play(3, 10, 6)
      play(4, 10, succeeded, cost)

      expect(await settle(4)).toMatchObject({ status: "succeeded" })
      expect(made()).toHaveLength(1)
      const [revert] = made()
      expect(revert).toMatchObject({ title: "Revert Tighten the build prompt", columnId: 100, labelIds: [206] })
      // A Run can't change a Flow, so reverting a prompt fix waits for a person.
      expect(revert!.delegateUserId).toBeUndefined()
      expect(revert!.description).toContain(ticket.identifier)
      expect(revert!.description).toContain(figure)
      expect(revert!.description).toContain("**Kind:** prompt")
      expect(revert!.description).toContain("**Flow:** `widgets`")
      const comments = await said(ticket.identifier)
      expect(comments).toHaveLength(1)
      expect(comments[0]).toContain("revert")
      expect(comments[0]).toContain(revert!.identifier)
      expect(comments[0]).toContain(figure)
      expect(comments[0]).not.toContain("kept")
    })
  }

  it("comments too soon on a version with fewer than 10 finished Runs, measured by hand, without asking the agent", async () => {
    const { plan, play, prompts, made, said, byHand, settle } = await setup()
    const ticket = plan.add({ title: "Tighten the build prompt", columnId: 103, labelIds: [206], description: experiment({ version: "widgets@4" }) })
    play(3, 10, 6)
    play(4, 6, 6)

    expect(await byHand(4)).toMatchObject({ status: "succeeded" })
    const comments = await said(ticket.identifier)
    expect(comments).toHaveLength(1)
    expect(comments[0]).toContain("too soon")
    expect(comments[0]).toContain("6 of 10 Runs")
    expect(prompts).toEqual([])
    expect(made()).toEqual([])

    // Too soon isn't a measure, so the version is still measured once it settles.
    play(4, 4, 4)
    await settle(4)
    expect((await said(ticket.identifier))[1]).toContain("kept")
  })

  it("measures a Done code fix with no Version line on the first version saved after it was completed, and only once", async () => {
    const { plan, play, prompts, said, settle } = await setup()
    const ticket = plan.add({ title: "Fix the parser", columnId: 103, labelIds: [206], description: experiment({ kind: "code" }) })
    // Not Done, so not yet an experiment.
    plan.add({ title: "Fix the lexer", columnId: 101, labelIds: [206], description: experiment({ kind: "code" }) })
    play(3, 10, 6)
    play(4, 10, 6)
    play(5, 10, 8)
    play(6, 10, 9)

    // Saved before the ticket was Done.
    expect(await settle(4)).toMatchObject({ status: "succeeded" })
    expect(await said(ticket.identifier)).toEqual([])

    // A comment after v5 was saved moves updatedAt, not when it was completed.
    plan.issues.find(i => i.id === ticket.id)!.updatedAt = "2026-12-12T00:00:00.000Z"
    expect(await settle(5)).toMatchObject({ status: "succeeded" })
    const comments = await said(ticket.identifier)
    expect(comments).toHaveLength(1)
    expect(comments[0]).toContain("kept")
    expect(comments[0]).toContain("Measured: widgets@5")
    expect(comments[0]).toContain("60% → 80%")

    expect(await settle(6)).toMatchObject({ status: "succeeded" })
    expect(await said(ticket.identifier)).toHaveLength(1)
    expect(prompts).toHaveLength(1)
  })

  it("measures a code fix told too soon by hand once its version settles", async () => {
    const { plan, play, prompts, said, settle, byHand } = await setup()
    const ticket = plan.add({ title: "Fix the parser", columnId: 103, labelIds: [206], description: experiment({ kind: "code" }) })
    play(4, 10, 6)
    play(5, 6, 6)

    await byHand(5)
    // Someone answers on the ticket too, after v5 was saved.
    plan.comment(ticket, "Thanks")
    plan.issues.find(i => i.id === ticket.id)!.updatedAt = "2026-12-12T00:00:00.000Z"
    expect(await said(ticket.identifier)).toEqual([expect.stringContaining("too soon"), "Thanks"])
    expect(prompts).toEqual([])

    play(5, 4, 2)
    await settle(5)
    const comments = await said(ticket.identifier)
    expect(comments).toHaveLength(3)
    expect(comments[2]).toContain("kept")
    expect(comments[2]).toContain("Measured: widgets@5")
  })

  it("measures every code fix completed between the version before and this one, and none completed earlier", async () => {
    const { plan, play, prompts, said, settle } = await setup()
    const parser = plan.add({ title: "Fix the parser", columnId: 103, labelIds: [206], description: experiment({ kind: "code" }) })
    const lexer = plan.add({ title: "Fix the lexer", columnId: 103, labelIds: [206], description: experiment({ kind: "code" }) })
    // Completed before v4 was saved, so v4 measures it, not v5.
    const old = plan.add({ title: "Fix the printer", columnId: 103, labelIds: [206], completedAt: "2026-11-10T00:00:00.000Z", description: experiment({ kind: "code" }) })
    play(4, 10, 6)
    play(5, 10, 8)

    expect(await settle(5)).toMatchObject({ status: "succeeded" })
    for (const ticket of [parser, lexer]) {
      const comments = await said(ticket.identifier)
      expect(comments).toHaveLength(1)
      expect(comments[0]).toContain("Measured: widgets@5")
    }
    expect(await said(old.identifier)).toEqual([])
    expect(prompts).toHaveLength(2)
  })

  it("measures every ticket naming the settled version", async () => {
    const { plan, play, said, settle } = await setup()
    const first = plan.add({ title: "Tighten the build prompt", columnId: 103, labelIds: [206], description: experiment({ version: "widgets@4" }) })
    const second = plan.add({ title: "Raise the build budget", columnId: 103, labelIds: [206], description: experiment({ kind: "limit", version: "widgets@4" }) })
    play(3, 10, 6)
    play(4, 10, 8)

    expect(await settle(4)).toMatchObject({ status: "succeeded" })
    for (const ticket of [first, second]) expect(await said(ticket.identifier)).toEqual([expect.stringContaining("kept")])
  })

  it("reverts when what was spent per success rose though the median cost fell", async () => {
    const { plan, play, made, settle } = await setup()
    plan.add({ title: "Tighten the build prompt", columnId: 103, labelIds: [206], description: experiment({ version: "widgets@4" }) })
    play(3, 10, 10, 2)
    play(4, 10, 10, [1, 1, 1, 1, 1, 1, 1, 1, 1, 100])

    await settle(4)
    expect(made()).toHaveLength(1)
    expect(made()[0]!.description).toContain("$2.00 → $10.90")
  })

  it("delegates the revert of a code fix to fl0-bot", async () => {
    const { plan, play, made, settle } = await setup()
    plan.add({ title: "Fix the parser", columnId: 103, labelIds: [206], description: experiment({ kind: "code" }) })
    play(4, 10, 6)
    play(5, 10, 3)

    await settle(5)
    expect(made()).toMatchObject([{ title: "Revert Fix the parser", columnId: 100, labelIds: [206], delegateUserId: "u-bot" }])
    expect(made()[0]!.description).toContain("**Kind:** code")
  })

  it("measures a Done ticket with no Kind line as a code fix, as every ticket was before step 5 ticketed other kinds", async () => {
    const { plan, play, said, settle } = await setup()
    const ticket = plan.add({ title: "Fix the parser", columnId: 103, labelIds: [206], description: experiment({ kind: null }) })
    play(4, 10, 6)
    play(5, 10, 8)

    await settle(5)
    expect(await said(ticket.identifier)).toEqual([expect.stringContaining("Measured: widgets@5")])
  })

  it("says there is nothing to compare with, and keeps nothing, when no earlier version has Runs", async () => {
    const { plan, play, prompts, made, said, settle } = await setup()
    const ticket = plan.add({ title: "Tighten the build prompt", columnId: 103, labelIds: [206], description: experiment({ version: "widgets@4" }) })
    play(4, 10, 8)

    expect(await settle(4)).toMatchObject({ status: "succeeded", ended: "none" })
    const comments = await said(ticket.identifier)
    expect(comments).toHaveLength(1)
    expect(comments[0]).toContain("no earlier version")
    expect(comments[0]).not.toContain("kept")
    expect(comments[0]).not.toContain("Measured:")
    expect(prompts).toEqual([])
    expect(made()).toEqual([])
  })

  it("ends succeeded with no comment or ticket when no experiment matches the settled version", async () => {
    const { plan, play, prompts, made, said, settle } = await setup()
    const other = plan.add({ title: "Tighten another prompt", columnId: 103, labelIds: [206], description: experiment({ version: "widgets@40" }) })
    play(3, 10, 6)
    play(4, 10, 2)

    expect(await settle(4)).toMatchObject({ status: "succeeded", ended: "none" })
    expect(await said(other.identifier)).toEqual([])
    expect(made()).toEqual([])
    expect(prompts).toEqual([])
  })

  it("reads the experiments without who they are handed to or who commented", async () => {
    const { log, plan, play, settle } = await setup()
    const ticket = plan.add({ title: "Tighten the build prompt", columnId: 103, labelIds: [206], delegateUserId: "u-person", description: experiment({ version: "widgets@4" }) })
    plan.comment(ticket, "Looks good to me")
    play(3, 10, 6)
    play(4, 10, 8)

    const { runId } = await settle(4)
    const read = log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "experiments")
    const issues = (read as { output: { issues: { delegate?: string; comments: { author: string | null }[] }[] } }).output.issues
    const mine = issues.find(i => i.comments.length)!
    expect(mine).not.toHaveProperty("delegate")
    expect(mine.comments.map(c => c.author)).toEqual([null])
  })
})
