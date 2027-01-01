import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { RocketChatClient, createItsaplan, createRocketChat } from "@fl0/adapters"
import { fakePlan, fakeRocketChat } from "@fl0/adapters/testing"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, type Executor, HumanExecutor, type NodeResult, StoreExecutor, SubflowExecutor, basicExecutors, channelRegistry } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { afterEach, describe, expect, it } from "vitest"
import { outputCatalog } from "../catalog.ts"
import { flowEntries } from "../cli/context.ts"
import { createFl0 } from "../fl0-adapter/index.ts"
import { FlowSwitch } from "../flow-switch.ts"
import { FlowFolder, formatFlow } from "../flows.ts"
import { bump, fixFlow, fixWorld } from "./fix.test-helper.ts"

const file = fileURLToPath(new URL("../../../../flows/self-improvement.json", import.meta.url))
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
  edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "b-d", from: { node: "build", port: "out" }, to: { node: "done", port: "in" } }],
})

let dir: string | undefined
let world: ReturnType<typeof fixWorld> | undefined
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
  world?.close()
  world = undefined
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

  const fl0 = createFl0({ open: () => ({ log, versions: new FlowVersions(db), flows: new FlowFolder(dir!), switches: new FlowSwitch(db) }), now: () => clock, secrets: () => [] })

  return { fl0, log, week: () => void (clock += 7 * DAY) }
}

type Problem = { id: string; title: string; kind: string; flowId: string; evidence: string; baseline: string; fix: string; cost: number; runs: number; share: number; confidence: number }
const problem = (id: string, more: Partial<Problem>): Problem => ({
  id: `widgets:${id}`, title: `Fix ${id}`, kind: "code", flowId: "widgets", evidence: `${id}: 2 Runs failed on budget spent`, baseline: `${id}: $8.50/week on 2 failed Runs`,
  fix: `Change ${id}`, cost: 8.5, runs: 2, share: 0.01, confidence: 2, ...more,
})
// How a finding is offered: its title and id, so two findings with one title are still told apart.
const choice = (id: string, title = `Fix ${id}`) => `${title} (widgets:${id})`
const diagnosis = {
  summary: "**1. widgets** spent $8.50 on two failed Runs: raise its build budget.",
  problems: [problem("budget", { kind: "limit", title: "Raise the build Node's budget" })],
}

// The real Flows and store Nodes over a fake board, a fake Rocket.Chat, fl0's own stats and a stand-in gh; the diagnosing and editing agents are stand-ins.
async function setup(weeks: ({ problems: Problem[] } | { fail: true })[] = [diagnosis]) {
  const plan = fakePlan()
  const jane = "u-person"
  plan.add({ title: "Cap the widgets retries (tried in week 48)", columnId: 103, labelIds: [206], delegateUserId: jane })
  plan.add({ title: "Undo, redo and auto layout", columnId: 100, delegateUserId: jane })
  plan.add({ title: "Shipped and not an experiment", columnId: 103 })

  const rc = fakeRocketChat()
  world = fixWorld()
  const w = world
  const adapters = {
    github: w.github,
    itsaplan: createItsaplan({ client: async () => plan.client }),
    rocketchat: createRocketChat({ client: async () => new RocketChatClient({ url: rc.url, userId: rc.userId, token: rc.token }, rc.fetch, rc.socket), onError: () => {} }),
    fl0: undefined as unknown as ReturnType<typeof fl0Stats>["fl0"],
  }
  const stats = fl0Stats()
  adapters.fl0 = stats.fl0

  const prompts: string[] = []
  const edits: string[] = []
  const agent: Executor<"agent"> = {
    run: async (node, ctx): Promise<NodeResult> => {
      // The fix Flow's agent bumps widgets, the only Flow the findings name.
      if (node.id === "edit") {
        edits.push(renderTemplate(node.prompt, ctx.data))
        bump(w, "flows/widgets.json", 2)

        return { kind: "finished", output: { file: "flows/widgets.json", version: 2, summary: "Raised the build Node's budget." }, sessionId: ctx.runId }
      }
      prompts.push(renderTemplate(node.prompt, ctx.data))

      const week = weeks[prompts.length - 1]!
      if ("fail" in week) return { kind: "failed", reason: "budget spent", cause: "agent" }

      return { kind: "finished", output: { summary: diagnosis.summary, ...week }, sessionId: ctx.runId }
    },
  }
  const channels = channelRegistry(adapters)
  const fix = await fixFlow()
  const subflow = new SubflowExecutor({ flows: id => (id === fix.id ? fix : undefined), engine: () => engine, log: stats.log })
  const engine: Engine = new Engine({ log: stats.log, workspaces: w.workspaces, channels, executors: { ...basicExecutors, agent, subflow, human: new HumanExecutor(channels), store: new StoreExecutor(adapters) } })

  const [entry] = await flowEntries([file])
  if (!entry?.ok) throw new Error("self-improvement.json isn't valid")
  const flow = Flow.parse(JSON.parse(JSON.stringify(entry.flow).replaceAll('"project":"FL0"', '"project":"TST"')))
  const sent = () => rc.messages.filter(m => m.u._id === rc.bot._id)
  const made = () => plan.issues.slice(3)
  // Starts the next week's Run, which goes as far as it can.
  let first = true
  const nextWeek = async () => {
    if (!first) stats.week()
    first = false
    const runId = engine.start(flow, { firedAt: new Date(NOW).toISOString(), cron: "0 7 * * 1" })
    const outcome = await engine.run(runId)
    const asked = engine.waiting(runId).find(w => w.nodeId === "ask")

    return { runId, outcome, asked }
  }

  return { adapters, prompts, edits, opened: w.opened, sent, made, plan, rc, engine, nextWeek, done: nextWeek().then(w => ({ ...w.outcome, runId: w.runId })) }
}

describe("self-improvement", () => {
  it("validates with the loader fl0 validate uses, and against the real adapters", async () => {
    const [entry] = await flowEntries([file])

    expect(entry).toMatchObject({ id: "self-improvement", ok: true })
    const { adapters } = await setup()
    expect(validateFlow(entry!.ok && entry!.flow, { adapters, outputs: outputCatalog(adapters) })).toMatchObject({ ok: true })
  })

  it("runs daily at 12:00 and by hand, read-only, within a $10 budget and one Run at a time", async () => {
    const [entry] = await flowEntries([file])
    const flow = entry!.ok ? entry!.flow : undefined

    const triggers = flow!.nodes.filter(n => n.type === "trigger")
    expect(triggers).toMatchObject([{ source: "cron", cron: "0 12 * * *" }, { source: "manual" }])
    expect(flow!.policy).toMatchObject({ budgetUsd: 10, maxAgents: 1, maxRuns: 1 })
    expect(flow!.policy.protect).toEqual(["flows/self-improvement*.json", "library/**", "packages/engine/src/guard*.ts", "packages/engine/src/executors/agent.ts"])

    const agents = flow!.nodes.filter(n => n.type === "agent")
    expect(agents).toHaveLength(1)
    const [diagnose] = agents
    expect(diagnose).toMatchObject({ id: "diagnose" })
    expect(diagnose!.type === "agent" && diagnose!.tools.every(t => ["Read", "Glob", "Grep"].includes(t))).toBe(true)
    expect(diagnose!.type === "agent" && diagnose!.budgetUsd! <= 5).toBe(true)
    expect(flow!.nodes.find(n => n.id === "ask")).toMatchObject({ type: "human", timeoutMin: 3 * 24 * 60, channels: [{ type: "ui" }, { type: "rocketchat", room: "#fl0" }] })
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

  it("offers only findings costing more than $20 or 5% of Runs, at confidence 2 or more", async () => {
    const week = [
      problem("dear", { cost: 25 }), problem("common", { share: 0.06 }), problem("edge", { cost: 20, share: 0.05, confidence: 3 }),
      problem("cheap", { cost: 10, share: 0.02, confidence: 3 }), problem("guess", { cost: 50, confidence: 1 }),
    ]
    const { engine, done } = await setup([{ problems: week }])

    expect(await done).toMatchObject({ status: "waiting" })
    const [ask] = engine.waiting((await done).runId)
    expect(ask).toMatchObject({ nodeId: "ask", options: { kind: "pick", choices: [choice("dear"), choice("common")] } })
    expect(ask!.question).toContain("dear: 2 Runs failed on budget spent")
    expect(ask!.question).toContain("Change dear")
    expect(ask!.question).toContain("dear: $8.50/week on 2 failed Runs")
    // The canvas shows the question as plain text.
    expect(ask!.question).not.toContain("**")
  })

  it("ends with nothing to approve when no finding passes", async () => {
    const { made, done } = await setup()

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(made()).toEqual([])
  })

  it("makes one ticket per approved fix of any kind, in Backlog, labelled, with its kind, evidence and baseline; only a code fix is delegated to fl0-bot", async () => {
    const week = [problem("parser", { cost: 40 }), problem("wording", { kind: "prompt", cost: 30 }), problem("declined", { cost: 22 })]
    const { engine, made, done } = await setup([{ problems: week }])
    const { runId } = await done

    expect(await engine.answer(runId, "ask", [choice("parser"), choice("wording")])).toMatchObject({ status: "succeeded" })
    expect(made().map(t => t.title)).toEqual(["Fix parser", "Fix wording"])
    // A flow, prompt or limit fix becomes a pull request to its Flow, for a person to merge.
    expect(made().map(t => t.delegateUserId)).toEqual(["u-bot", undefined])
    for (const [ticket, id, kind] of [[made()[0]!, "parser", "code"], [made()[1]!, "wording", "prompt"]] as const) {
      expect(ticket).toMatchObject({ columnId: 100 })
      expect(ticket.labelIds).toEqual([206])
      expect(ticket.description).toContain(`${id}: 2 Runs failed on budget spent`)
      expect(ticket.description).toContain(`${id}: $8.50/week on 2 failed Runs`)
      expect(ticket.description).toContain(`**Kind:** ${kind}`)
    }
  })

  it("opens one pull request a Flow, for its costliest approved fix, with its evidence and baseline, and names the version on its ticket; a code fix opens none", async () => {
    const week = [problem("parser", { cost: 40 }), problem("wording", { kind: "prompt", cost: 30 }), problem("budget", { kind: "limit", cost: 25 })]
    const { engine, made, edits, opened, done } = await setup([{ problems: week }])
    const { runId } = await done

    expect(await engine.answer(runId, "ask", [choice("parser"), choice("wording"), choice("budget")])).toMatchObject({ status: "succeeded" })
    expect(made().map(t => t.title)).toEqual(["Fix parser", "Fix wording", "Fix budget"])
    expect(edits).toHaveLength(1)
    expect(edits[0]).toContain("Change wording")

    expect(opened).toHaveLength(1)
    const wording = made()[1]!
    expect(opened[0]).toMatchObject({ head: `self-improvement/widgets/${wording.identifier}`, title: `${wording.identifier} Fix wording`, labels: ["self-improvement"] })
    expect(opened[0]!.body).toContain("wording: 2 Runs failed on budget spent")
    expect(opened[0]!.body).toContain("wording: $8.50/week on 2 failed Runs")

    // The line step 3 reads to find the ticket when widgets@2 settles.
    expect(wording.description!.split("\n")).toContain("Version: widgets@2")
    expect(made().filter(t => t.description!.includes("Version:"))).toEqual([wording])
  })

  it("opens no pull request when only code fixes are approved", async () => {
    const { engine, edits, opened, done } = await setup([{ problems: [problem("parser", { cost: 40 })] }])

    expect(await engine.answer((await done).runId, "ask", [choice("parser")])).toMatchObject({ status: "succeeded" })
    expect(edits).toEqual([])
    expect(opened).toEqual([])
  })

  it("tells apart two findings with one title, so ticking one tickets only it", async () => {
    const week = [problem("parser", { cost: 40, title: "Fix the parser" }), problem("lexer", { cost: 30, title: "Fix the parser" })]
    const { engine, made, done } = await setup([{ problems: week }])
    const { runId } = await done

    expect(engine.waiting(runId)[0]).toMatchObject({ options: { choices: [choice("parser", "Fix the parser"), choice("lexer", "Fix the parser")] } })
    await engine.answer(runId, "ask", [choice("lexer", "Fix the parser")])
    expect(made()).toHaveLength(1)
    expect(made()[0]!.description).toContain("lexer: 2 Runs failed")
  })

  it("takes the same answer as a numbered reply in the Rocket.Chat thread", async () => {
    const week = [problem("parser", { cost: 40 }), problem("declined", { cost: 22 })]
    const { engine, rc, sent, made, done } = await setup([{ problems: week }])
    const { runId } = await done
    const thread = sent().find(m => m.msg.includes("Fix parser"))!
    expect(thread.msg).toContain(`1. ${choice("parser")}`)

    const outcome = new Promise(resolve => engine.listen(runId, "ask", resolve))
    rc.replyInThread("u-person", thread._id, "1")
    expect(await (await outcome as Promise<unknown>)).toMatchObject({ status: "succeeded" })
    expect(made().map(t => t.title)).toEqual(["Fix parser"])
  })

  it("doesn't offer a declined finding again the next week unless its evidence grows", async () => {
    const declined = problem("declined", { cost: 22 })
    const weeks = [
      { problems: [problem("parser", { cost: 40 }), declined] },
      { problems: [declined, problem("fresh", { cost: 30 })] },
      { problems: [declined] },
      { problems: [{ ...declined, cost: 35, runs: 4 }] },
    ]
    const { engine, nextWeek, done } = await setup(weeks)
    await engine.answer((await done).runId, "ask", [choice("parser")])

    const second = await nextWeek()
    expect(second.asked).toMatchObject({ options: { choices: [choice("fresh")] } })
    await engine.answer(second.runId, "ask", [])

    // Two weeks on, with no other finding, it is still remembered.
    expect((await nextWeek()).outcome).toMatchObject({ status: "succeeded" })
    expect((await nextWeek()).asked).toMatchObject({ options: { choices: [choice("declined")] } })
  })

  it("still remembers a declined finding after a week whose Run failed at Diagnose", async () => {
    const declined = problem("declined", { cost: 22 })
    const weeks = [{ problems: [problem("parser", { cost: 40 }), declined] }, { fail: true as const }, { problems: [declined, problem("fresh", { cost: 30 })] }]
    const { engine, nextWeek, done } = await setup(weeks)
    await engine.answer((await done).runId, "ask", [choice("parser")])

    expect((await nextWeek()).outcome).toMatchObject({ status: "failed" })
    expect((await nextWeek()).asked).toMatchObject({ options: { choices: [choice("fresh")] } })
  })

  it("makes no tickets when no one answers in 3 days, and counts that as none approved", async () => {
    const { engine, made, nextWeek, done } = await setup([{ problems: [problem("parser", { cost: 40 })] }, { problems: [problem("parser", { cost: 40 })] }])
    const { runId } = await done

    expect(await engine.timeout(runId, "ask")).toMatchObject({ status: "succeeded" })
    expect(made()).toEqual([])
    expect((await nextWeek()).outcome).toMatchObject({ status: "succeeded" })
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
