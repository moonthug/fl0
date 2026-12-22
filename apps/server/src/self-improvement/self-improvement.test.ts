import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { RocketChatClient, createItsaplan, createRocketChat } from "@fl0/adapters"
import { fakePlan, fakeRocketChat } from "@fl0/adapters/testing"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, type Executor, MemoryEventLog, type NodeResult, StoreExecutor, type Workspaces, basicExecutors } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { afterEach, describe, expect, it } from "vitest"
import { outputCatalog } from "../catalog.ts"
import { flowEntries } from "../cli/context.ts"
import { createFl0 } from "../fl0-adapter/index.ts"
import { FlowSwitch } from "../flow-switch.ts"
import { FlowFolder, formatFlow } from "../flows.ts"

const file = fileURLToPath(new URL("./self-improvement.json", import.meta.url))
const NOW = Date.parse("2026-12-21T07:00:00.000Z")
const DAY = 24 * 60 * 60 * 1000
const PERSON = /jane[ .]example/i

const flowOf = (id: string, name: string, trigger: Record<string, unknown>) => Flow.parse({
  id, name, version: 1, policy: { budgetUsd: 5 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", x: 0, y: 0, ...trigger },
    { id: "build", type: "script", label: "Build", cmd: ["true"], x: 0, y: 0 },
    { id: "done", type: "end", label: "Done", x: 0, y: 0 },
  ],
  edges: [{ id: "s-b", from: "start", to: "build" }, { id: "b-d", from: "build", to: "done" }],
})

let dir: string | undefined
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

// The real fl0 adapter over two Flows, one whose trigger names a person, and a week of their Runs.
function fl0Stats() {
  dir = mkdtempSync(join(tmpdir(), "fl0-self-improvement-"))
  writeFileSync(join(dir, "widgets.json"), formatFlow(flowOf("widgets", "Widgets", { source: "manual" })))
  writeFileSync(join(dir, "queue.json"), formatFlow(flowOf("queue", "Jane Example's queue", { source: "adapter", adapter: "tracker", event: "issue.queue", config: { delegate: "Jane Example" } })))

  const db = openDb(":memory:")
  let clock = NOW - 2 * DAY
  const log = new SqliteEventLog(db, () => new Date(clock))
  for (const runId of ["w1", "w2"]) {
    log.append({ kind: "run.started", runId, flowId: "widgets", flowVersion: 1, trigger: {} })
    log.append({ kind: "node.failed", runId, nodeId: "build", reason: "budget spent", costUsd: 4.25 })
    log.append({ kind: "run.finished", runId, status: "failed", reason: "budget spent" })
    clock += 1000
  }
  log.append({ kind: "run.started", runId: "q1", flowId: "queue", flowVersion: 1, trigger: { issue: { delegate: "Jane Example" } } })
  log.append({ kind: "run.finished", runId: "q1", status: "stopped", reason: "stopped by Jane Example" })

  return createFl0({ open: () => ({ log, versions: new FlowVersions(db), flows: new FlowFolder(dir!), switches: new FlowSwitch(db) }), now: () => NOW, secrets: () => [] })
}

type Problem = { kind: string; flowId: string; evidence: string; fix: string; cost: number; confidence: number }
const diagnosis = {
  summary: "**1. widgets** spent $8.50 on two failed Runs: raise its build budget.",
  problems: [{ kind: "limit", flowId: "widgets", evidence: "2 Runs failed on budget spent", fix: "Raise the build Node's budget", cost: 8.5, confidence: 2 }] satisfies Problem[],
}

// The real Flow and store Nodes over a fake board, a fake Rocket.Chat and fl0's own stats; the diagnosing agent is a stand-in.
async function setup() {
  const plan = fakePlan()
  const jane = "u-person"
  plan.add({ title: "Cap the widgets retries (tried in week 48)", columnId: 103, labelIds: [206], delegateUserId: jane })
  plan.add({ title: "Undo, redo and auto layout", columnId: 100, delegateUserId: jane })
  plan.add({ title: "Shipped and not an experiment", columnId: 103 })

  const rc = fakeRocketChat()
  const adapters = {
    itsaplan: createItsaplan({ client: async () => plan.client }),
    rocketchat: createRocketChat({ client: async () => new RocketChatClient({ url: rc.url, userId: rc.userId, token: rc.token }, rc.fetch, rc.socket), onError: () => {} }),
    fl0: fl0Stats(),
  }

  const prompts: string[] = []
  const agent: Executor<"agent"> = {
    run: async (node, ctx): Promise<NodeResult> => {
      prompts.push(renderTemplate(node.prompt, ctx.data))

      return { kind: "finished", output: diagnosis, sessionId: ctx.runId }
    },
  }
  const workspaces: Workspaces = { open: async () => ({ type: "shared", path: process.cwd() }), close: async () => ({ removed: false }) }
  const engine = new Engine({ log: new MemoryEventLog(), workspaces, executors: { ...basicExecutors, agent, store: new StoreExecutor(adapters) } })

  const [entry] = await flowEntries([file])
  if (!entry?.ok) throw new Error("self-improvement.json isn't valid")
  const flow = Flow.parse(JSON.parse(JSON.stringify(entry.flow).replaceAll('"project":"FL0"', '"project":"TST"')))
  const runId = engine.start(flow, { firedAt: new Date(NOW).toISOString(), cron: "0 7 * * 1" })
  const sent = () => rc.messages.filter(m => m.u._id === rc.bot._id)

  return { adapters, prompts, sent, done: engine.run(runId) }
}

describe("self-improvement", () => {
  it("validates with the loader fl0 validate uses, and against the real adapters", async () => {
    const [entry] = await flowEntries([file])

    expect(entry).toMatchObject({ id: "self-improvement", ok: true })
    const { adapters } = await setup()
    expect(validateFlow(entry!.ok && entry!.flow, { adapters, outputs: outputCatalog(adapters) })).toMatchObject({ ok: true })
  })

  it("runs Mondays at 07:00 and by hand, read-only, within a $5 budget and one Run at a time", async () => {
    const [entry] = await flowEntries([file])
    const flow = entry!.ok ? entry!.flow : undefined

    const triggers = flow!.nodes.filter(n => n.type === "trigger")
    expect(triggers).toMatchObject([{ source: "cron", cron: "0 7 * * 1" }, { source: "manual" }])
    expect(flow!.policy).toMatchObject({ budgetUsd: 5, maxAgents: 1, maxRuns: 1 })
    expect(flow!.policy.protect).toEqual(["flows/self-improvement.json", "library/**", "packages/engine/src/guard*.ts", "packages/engine/src/executors/agent.ts"])

    const agents = flow!.nodes.filter(n => n.type === "agent")
    expect(agents).toHaveLength(1)
    const [diagnose] = agents
    expect(diagnose).toMatchObject({ id: "diagnose" })
    expect(diagnose!.type === "agent" && diagnose!.tools.every(t => ["Read", "Glob", "Grep"].includes(t))).toBe(true)
    expect(diagnose!.type === "agent" && diagnose!.budgetUsd! <= 5).toBe(true)
  })

  it("shows the agent the week's stats, past experiments and the backlog, and posts its ranked report once", async () => {
    const { prompts, sent, done } = await setup()

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('"id":"widgets"')
    expect(prompts[0]).toContain("8.5")
    expect(prompts[0]).toContain("Cap the widgets retries (tried in week 48)")
    expect(prompts[0]).toContain("Undo, redo and auto layout")
    expect(prompts[0]).not.toContain("Shipped and not an experiment")

    expect(sent()).toHaveLength(1)
    expect(sent()[0]!.msg).toContain(diagnosis.summary)
  })

  it("names no person, in what the agent reads or in the report", async () => {
    const { prompts, sent, done } = await setup()
    await done

    expect(prompts[0]).not.toMatch(PERSON)
    // The fake board's person is alex, the delegate of two seeded tickets.
    expect(prompts[0]).not.toMatch(/\balex\b/i)
    expect(sent()[0]!.msg).not.toMatch(PERSON)
  })
})
