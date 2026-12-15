import { readFileSync } from "node:fs"
import { createItsaplan } from "@fl0/adapters"
import { fakePlan } from "@fl0/adapters/testing"
import { Engine, type Executor, MemoryEventLog, type NodeResult, StoreExecutor, type Workspaces, basicExecutors } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { describe, expect, it } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-pick-next.json", import.meta.url), "utf8"))

const BACKLOG = 100
const TODO = 101
const IN_REVIEW = 105

type Board = ReturnType<typeof fakePlan>

// The real Flow and store nodes over a fake board; the picking agent is a stand-in that answers with `pick`.
function setup(fill: (plan: Board) => void, pick: (prompt: string) => { key: string; why: string } = () => ({ key: "", why: "" })) {
  const plan = fakePlan()
  fill(plan)
  const adapters = { itsaplan: createItsaplan({ client: async () => plan.client }) }

  const prompts: string[] = []
  const agent: Executor<"agent"> = {
    run: async (node, ctx): Promise<NodeResult> => {
      const prompt = renderTemplate(node.prompt, ctx.data)
      prompts.push(prompt)

      return { kind: "finished", output: pick(prompt), sessionId: ctx.runId }
    },
  }
  const workspaces: Workspaces = { open: async () => ({ type: "shared", path: process.cwd() }), close: async () => ({ removed: false }) }

  const log = new MemoryEventLog()
  const engine = new Engine({ log, workspaces, executors: { ...basicExecutors, agent, store: new StoreExecutor(adapters) } })
  // The fake board is project TST, with its Backlog called Ideas.
  const json = JSON.stringify(flowJson).replaceAll('"project":"FL0"', '"project":"TST"').replaceAll('"from":"Backlog"', '"from":"Ideas"')
  const runId = engine.start(Flow.parse(JSON.parse(json)), { firedAt: "2026-12-15T13:00:00.000Z", cron: "*/15 * * * *" })

  const comments = () => plan.calls.filter(c => c.tool === "add_comment").map(c => c.args.body)
  // A succeeded run keeps no reason, so the End it reached is read from the log.
  const end = () => {
    const ended = log.read(runId).find(e => e.kind === "node.finished" && e.nodeId.startsWith("end-"))

    return ended && ended.kind === "node.finished" ? { id: ended.nodeId, ...(ended.output as { reason?: string }) } : undefined
  }

  return { plan, adapters, prompts, comments, end, done: engine.run(runId) }
}

const bots = (plan: Board, title: string, more: Parameters<Board["add"]>[0] | object = {}) =>
  plan.add({ title, columnId: BACKLOG, delegateUserId: "u-bot", ...more })

describe("fl0-pick-next", () => {
  it("runs every 15 minutes and validates against the real adapters", () => {
    const { adapters } = setup(() => {})

    expect(flowJson.nodes[0]).toMatchObject({ type: "trigger", source: "cron", cron: "*/15 * * * *" })
    expect(validateFlow(flowJson, { adapters })).toMatchObject({ ok: true })
  })

  it("moves the agent's pick to Todo and says why on the ticket", async () => {
    const { plan, prompts, comments, end, done } = setup(
      plan => {
        bots(plan, "Spike: ports", { priority: "high" })
        bots(plan, "Add --quiet", { description: "Print only the outcome." })
        plan.add({ title: "Undo and redo", columnId: 103 })
      },
      () => ({ key: "TST-2", why: "Small and clear; the spike needs a decision first." }),
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(end()?.reason).toBe("TST-2 to Todo")
    expect(plan.issues.map(i => i.columnId)).toEqual([BACKLOG, TODO, 103])
    expect(comments()).toEqual(["Picked for Todo by fl0-pick-next: Small and clear; the spike needs a decision first."])

    // The agent sees each candidate whole, and the rest of the board for what's done.
    expect(prompts[0]).toContain("Print only the outcome.")
    expect(prompts[0]).toContain("Undo and redo")
  })

  it("offers only fl0-bot's unblocked, unparked Backlog tickets", async () => {
    const { prompts, done } = setup(plan => {
      bots(plan, "the bot's")
      plan.add({ title: "the person's", columnId: BACKLOG, delegateUserId: "u-person" })
      bots(plan, "parked", { labelIds: [201] })
      plan.block(plan.add({ title: "blocker", columnId: 102 }), bots(plan, "blocked"))
    })

    expect(await done).toMatchObject({ status: "succeeded" })
    const candidates = prompts[0]!.split("The whole board")[0]!
    expect(candidates).toContain("the bot's")
    expect(candidates).not.toMatch(/"title":"(the person's|parked|blocked)"/)
  })

  it("moves nothing when the agent picks nothing, and ends with its reason", async () => {
    const { plan, comments, end, done } = setup(
      plan => bots(plan, "M3: Scale up"),
      () => ({ key: "", why: "Only a milestone is left." }),
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(end()?.reason).toBe("Only a milestone is left.")
    expect(plan.issues[0]!.columnId).toBe(BACKLOG)
    expect(comments()).toEqual([])
  })

  it("moves nothing when the agent names a ticket that isn't a candidate", async () => {
    const { plan, done } = setup(
      plan => {
        bots(plan, "a candidate")
        plan.add({ title: "someone else's", columnId: BACKLOG })
      },
      () => ({ key: "TST-2", why: "It looked good." }),
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(plan.issues.map(i => i.columnId)).toEqual([BACKLOG, BACKLOG])
  })

  it("doesn't ask the agent when Todo already holds 2 tickets", async () => {
    const { prompts, end, done } = setup(plan => {
      plan.add({ title: "one", columnId: TODO })
      plan.add({ title: "two", columnId: TODO })
      bots(plan, "waiting")
    })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(end()?.reason).toBe("Todo has 2 tickets or 5 are in review")
    expect(prompts).toEqual([])
  })

  it("doesn't ask the agent while 5 PRs wait in review", async () => {
    const { prompts, done } = setup(plan => {
      for (let i = 0; i < 5; i++) plan.add({ title: `pr ${i}`, columnId: IN_REVIEW })
      bots(plan, "waiting")
    })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(prompts).toEqual([])
  })

  it("doesn't ask the agent when the Backlog has nothing for fl0-bot", async () => {
    const { prompts, end, done } = setup(plan => {
      plan.add({ title: "one", columnId: TODO })
      plan.add({ title: "the person's", columnId: BACKLOG })
    })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(end()?.reason).toBe("nothing in the Backlog is handed to fl0-bot and unblocked")
    expect(prompts).toEqual([])
  })
})
