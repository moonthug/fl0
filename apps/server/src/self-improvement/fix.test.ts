import { createItsaplan } from "@fl0/adapters"
import { fakePlan } from "@fl0/adapters/testing"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, type Executor, Guard, type NodeResult, StoreExecutor, basicExecutors, channelRegistry } from "@fl0/engine"
import { renderTemplate, validateFlow } from "@fl0/graph"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { outputCatalog } from "../catalog.ts"
import { createFl0 } from "../fl0-adapter/index.ts"
import { FlowSwitch } from "../flow-switch.ts"
import { FlowFolder } from "../flows.ts"
import { APP, bump, fixFlow, fixWorld, widgets } from "./fix.test-helper.ts"

const DAY = 24 * 60 * 60 * 1000

// What the self-improvement Flow hands the fix Flow for one approved Flow fix.
const FIX = {
  key: "TST-1", flowId: "widgets", kind: "limit", title: "Cap the build Node's time", finding: "widgets:limit:build",
  evidence: "4 of 10 Runs hung at build until stopped", baseline: "$31/week on 4 stopped Runs", fix: "Give build a 15 minute timeout",
}
const TICKET = "Found by Self Improvement in Flow `widgets`.\n\n**Kind:** limit\n\n**Evidence:** 4 of 10 Runs hung at build until stopped"

let world: ReturnType<typeof fixWorld> | undefined
afterEach(() => {
  world?.close()
  world = undefined
})

type Edit = (attempt: number, w: ReturnType<typeof fixWorld>) => { file: string; version: number }

// The real fix Flow, gate and store Nodes over a temporary repo, a stand-in gh and pnpm, and a fake board; the editing agent is a stand-in.
async function setup(o: { open?: string[]; savedDaysAgo?: number; edit?: Edit } = {}) {
  world = fixWorld({ open: o.open })
  const w = world
  const db = openDb(":memory:")
  const log = new SqliteEventLog(db)
  const versions = new FlowVersions(db)
  versions.see(widgets(1), { source: "file", savedAt: new Date(Date.now() - (o.savedDaysAgo ?? 30) * DAY).toISOString() })
  const fl0 = createFl0({ open: () => ({ log, versions, flows: new FlowFolder(join(w.repo, "flows")), switches: new FlowSwitch(db) }), now: () => Date.now(), secrets: () => [] })

  const plan = fakePlan()
  plan.add({ title: FIX.title, columnId: 100, labelIds: [206], description: TICKET })
  const adapters = { github: w.github, itsaplan: createItsaplan({ client: async () => plan.client }), fl0 }

  const prompts: string[] = []
  const edit = o.edit ?? ((_, world) => (bump(world, "flows/widgets.json", 2), { file: "flows/widgets.json", version: 2 }))
  const agent: Executor<"agent"> = {
    run: async (node, ctx): Promise<NodeResult> => {
      prompts.push(renderTemplate(node.prompt, ctx.data))
      const { file, version } = edit(prompts.length, w)

      return { kind: "finished", output: { file, version, summary: "Gave build a 15 minute timeout." }, sessionId: ctx.runId }
    },
  }
  const engine = new Engine({ log, workspaces: w.workspaces, channels: channelRegistry(adapters), executors: { ...basicExecutors, agent, store: new StoreExecutor(adapters) } })
  const flow = await fixFlow()
  const ticket = () => plan.issues[0]!
  const comments = async () => {
    const { items } = await plan.client.call("list_issue_activity", { issueId: ticket().id, order: "asc" }) as { items: { body: string }[] }

    return items.map(c => c.body)
  }
  const run = async () => {
    const runId = engine.start(flow, FIX)

    return { ...(await engine.run(runId)), ended: log.read(runId).filter(e => e.kind === "node.finished").map(e => e.nodeId).at(-1) }
  }

  return { w, adapters, flow, prompts, ticket, comments, run }
}

describe("self-improvement-fix", () => {
  it("validates with the loader fl0 validate uses, and against the real adapters", async () => {
    const { adapters, flow } = await setup()

    expect(validateFlow(flow, { adapters, outputs: outputCatalog(adapters) })).toMatchObject({ ok: true })
  })

  it("works in a worktree of its own per fix, never changes Self Improvement's files, and lets its one agent only read and edit", async () => {
    const { flow } = await setup()

    expect(flow.workspace).toEqual({ type: "worktree", branch: "self-improvement/{{trigger.flowId}}/{{trigger.key}}" })
    expect(flow.policy.protect).toContain("flows/self-improvement*.json")
    expect(flow.policy).toMatchObject({ maxAgents: 1, maxRuns: 1 })
    const agents = flow.nodes.filter(n => n.type === "agent")
    expect(agents).toHaveLength(1)
    expect(agents[0]!.type === "agent" && agents[0]!.tools).toEqual(["Read", "Edit", "Glob", "Grep"])
  })

  it("turns an approved Flow fix into one pull request as the App, labelled, with its evidence and baseline, and names the version on its ticket", async () => {
    const { w, prompts, ticket, comments, run } = await setup()

    expect(await run()).toMatchObject({ status: "succeeded", ended: "end" })
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain(FIX.fix)
    expect(prompts[0]).toContain(FIX.evidence)

    expect(w.opened).toHaveLength(1)
    const [pr] = w.opened
    expect(pr).toMatchObject({ head: "self-improvement/widgets/TST-1", title: "TST-1 Cap the build Node's time", labels: ["self-improvement"] })
    expect(pr!.body).toContain(`**Evidence:** ${FIX.evidence}`)
    expect(pr!.body).toContain(`**Baseline:** ${FIX.baseline}`)
    expect(pr!.body).toContain("Gave build a 15 minute timeout.")

    expect(w.head()).toBe("self-improvement/widgets/TST-1")
    expect(w.log().trim().split("\n")).toEqual([`${APP.name} <${APP.email}>|TST-1 Cap the build Node's time`])
    expect(JSON.parse(w.read("flows/widgets.json"))).toMatchObject({ version: 2 })

    // Exactly the line step 3 reads, so it measures this ticket when widgets@2 settles.
    expect(ticket().description!.split("\n")).toContain("Version: widgets@2")
    expect(ticket().description).toContain(TICKET)
    expect(await comments()).toEqual([expect.stringContaining("Pull request: https://github.com/acme/widgets/pull/42")])
  })

  it("runs fl0 validate and the tests that read the Flow's file before it opens anything", async () => {
    const { w, run } = await setup()
    await run()

    expect(w.pnpm()).toEqual(["install --frozen-lockfile", "fl0 validate", "exec vitest run src/widgets.test.ts"])
  })

  it("sends a failing gate back to the agent once, with what failed, then stops without a pull request", async () => {
    const { w, prompts, ticket, comments, run } = await setup()
    w.failValidate(true)

    expect(await run()).toMatchObject({ status: "failed" })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain("widgets: node build has no edge out")
    expect(w.opened).toEqual([])
    expect(ticket().description).not.toContain("Version:")
    expect(await comments()).toEqual([expect.stringContaining("checks failed both times")])
  })

  it("opens the pull request once the agent's second try passes", async () => {
    const { w, prompts, run } = await setup({
      edit: (attempt, world) => {
        bump(world, "flows/widgets.json", attempt === 1 ? 3 : 2)

        return { file: "flows/widgets.json", version: attempt === 1 ? 3 : 2 }
      },
    })

    expect(await run()).toMatchObject({ status: "succeeded" })
    expect(prompts[1]).toContain("bump it once, from 1 to 2")
    expect(w.opened).toHaveLength(1)
  })

  it.each([
    ["Self Improvement's own file", (w: ReturnType<typeof fixWorld>) => (bump(w, "flows/self-improvement.json", 2), { file: "flows/self-improvement.json", version: 2 }), "Self Improvement's own Flow"],
    ["a second file", (w: ReturnType<typeof fixWorld>) => (bump(w, "flows/widgets.json", 2), w.write("README.md", "hi\n"), { file: "flows/widgets.json", version: 2 }), "README.md"],
    ["no version bump", (w: ReturnType<typeof fixWorld>) => (bump(w, "flows/widgets.json", 1), { file: "flows/widgets.json", version: 1 }), "bump it once, from 1 to 2"],
    ["a file outside flows/", (w: ReturnType<typeof fixWorld>) => (w.write("apps/server/src/widgets.test.ts", "// changed\n"), { file: "apps/server/src/widgets.test.ts", version: 2 }), "not a Flow's file in flows/"],
  ])("refuses %s at the gate, and opens nothing", async (_, change, said) => {
    const { w, prompts, run } = await setup({ edit: (_, world) => change(world) })

    expect(await run()).toMatchObject({ status: "failed" })
    expect(prompts[1]).toContain(said)
    expect(w.opened).toEqual([])
  })

  it("refuses an agent's edit of flows/self-improvement.json, or of its siblings, before it happens", async () => {
    const { w, flow } = await setup()
    const guard = new Guard(flow.policy, w.repo)

    for (const file of ["flows/self-improvement.json", "flows/self-improvement-measure.json", "flows/self-improvement-fix.json"]) {
      expect(guard.check("Edit", { file_path: join(w.repo, file) })).toMatchObject({ allowed: false })
      expect(guard.check("Write", { file_path: file })).toMatchObject({ allowed: false })
    }
    expect(guard.check("Edit", { file_path: join(w.repo, "flows/widgets.json") })).toEqual({ allowed: true })
  })

  it.each([
    ["a fix to it is still open", { open: ["self-improvement/widgets/TST-0"] }],
    ["it changed in the last 7 days", { savedDaysAgo: 2 }],
  ])("opens no pull request while %s, and says so on the ticket", async (_, o) => {
    const { w, prompts, ticket, comments, run } = await setup(o)

    expect(await run()).toMatchObject({ status: "succeeded", ended: "waited" })
    expect(prompts).toEqual([])
    expect(w.opened).toEqual([])
    expect(ticket().description).not.toContain("Version:")
    expect(await comments()).toEqual([expect.stringContaining("one change a week")])
  })

  it("isn't held back by another Flow's open fix, whose id only starts the same", async () => {
    const { w, run } = await setup({ open: ["self-improvement/widgets-extra/TST-0"] })

    expect(await run()).toMatchObject({ status: "succeeded", ended: "end" })
    expect(w.opened).toHaveLength(1)
  })
})
