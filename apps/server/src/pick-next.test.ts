import { readFileSync } from "node:fs"
import { RocketChatClient, createItsaplan, createRocketChat } from "@fl0/adapters"
import { fakePlan, fakeRocketChat } from "@fl0/adapters/testing"
import { Engine, type Executor, HumanExecutor, MemoryEventLog, type NodeResult, type RunOutcome, StoreExecutor, type Workspaces, basicExecutors, channelRegistry } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { afterEach, describe, expect, it, vi } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-pick-next.json", import.meta.url), "utf8"))

const BACKLOG = 100
const TODO = 101
const PARKED = 201
const PROPOSED = 205

type Board = ReturnType<typeof fakePlan>
type Pick = { key: string; title: string; why: string }

// The real Flow, store nodes and channels over a fake board and a fake Rocket.Chat; the picking agent is a stand-in that answers with `pick`.
function setup(fill: (plan: Board) => void, pick: (prompt: string) => Pick = () => ({ key: "", title: "", why: "" })) {
  const plan = fakePlan()
  fill(plan)
  const rc = fakeRocketChat()
  rc.setName("alexId", "Alex")
  const rocketchat = createRocketChat({ client: async () => new RocketChatClient({ url: rc.url, userId: rc.userId, token: rc.token }, rc.fetch, rc.socket), onError: () => {} })
  const adapters = { itsaplan: createItsaplan({ client: async () => plan.client, pollIntervalSec: 5 }), rocketchat }
  const channels = channelRegistry(adapters)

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
  const engine = new Engine({ log, workspaces, channels, executors: { ...basicExecutors, agent, store: new StoreExecutor(adapters), human: new HumanExecutor(channels) } })
  // The fake board is project TST, with its Backlog called Ideas.
  const json = JSON.stringify(flowJson).replaceAll('"project":"FL0"', '"project":"TST"').replaceAll('"from":"Backlog"', '"from":"Ideas"')
  const runId = engine.start(Flow.parse(JSON.parse(json)), { firedAt: "2026-12-15T13:00:00.000Z", cron: "*/15 * * * *" })

  // A succeeded run keeps no reason, so the End it reached is read from the log.
  const end = () => {
    const ended = log.read(runId).find(e => e.kind === "node.finished" && e.nodeId.startsWith("end-"))

    return ended && ended.kind === "node.finished" ? { id: ended.nodeId, ...(ended.output as { reason?: string }) } : undefined
  }
  const question = () => rc.messages.find(m => m.u._id === rc.bot._id && !m.tmid)

  // Answers in the question's Rocket.Chat thread, as fl0 watch listens, and gives the run's outcome.
  const answer = async (text: string): Promise<RunOutcome | undefined> => {
    vi.useFakeTimers()
    let answered: Promise<RunOutcome> | undefined
    const stop = engine.listen(runId, "ask", result => (answered ??= result))
    await vi.advanceTimersByTimeAsync(0)
    rc.replyInThread("alexId", question()!._id, text)
    await vi.advanceTimersByTimeAsync(5000)
    stop()
    vi.useRealTimers()

    return answered
  }

  return { plan, rc, prompts, end, question, answer, engine, runId, done: engine.run(runId) }
}

const bots = (plan: Board, title: string, more: object = {}) => plan.add({ title, columnId: BACKLOG, delegateUserId: "u-bot", ...more })
const retitles = (plan: Board) => plan.calls.filter(c => c.tool === "update_issue" && "title" in c.args)
const picks = (key: string): Pick => ({ key, title: "Add --quiet", why: "Small and clear; the spike needs a decision first." })

describe("fl0-pick-next", () => {
  afterEach(() => vi.useRealTimers())

  it("runs every 15 minutes and validates against the real adapters", () => {
    const adapters = { itsaplan: createItsaplan({ client: async () => fakePlan().client }), rocketchat: createRocketChat({ client: async () => { throw new Error("offline") } }) }

    expect(flowJson.nodes[0]).toMatchObject({ type: "trigger", source: "cron", cron: "*/15 * * * *" })
    expect(validateFlow(flowJson, { adapters })).toMatchObject({ ok: true })
  })

  it("labels its pick proposed and asks on Rocket.Chat and the ticket whether to move it, then waits", async () => {
    const { plan, prompts, question, done } = setup(
      plan => {
        bots(plan, "Spike: ports", { priority: "high" })
        bots(plan, "Add --quiet", { description: "Print only the outcome." })
        plan.add({ title: "Undo and redo", columnId: 103 })
      },
      () => picks("TST-2"),
    )

    expect(await done).toMatchObject({ status: "waiting" })
    expect(plan.issues[1]).toMatchObject({ columnId: BACKLOG, labelIds: [PROPOSED] })
    expect(question()!.msg).toBe(
      "fl0 suggests building TST-2 (Add --quiet) next. Small and clear; the spike needs a decision first.\n\nMove it to Todo? yes moves it; no parks it. If the title is off, correct it here and yes saves it to the ticket first.\n\nReply with one line per field, as name: value\n- move: Move it to Todo?, one of: yes, no (now: yes)\n- title: Title (now: Add --quiet)\nReply `ok` to keep these, or send only the fields you change.\n\nReply in this thread to answer.",
    )
    expect(plan.calls.find(c => c.tool === "add_comment")!.args.body).toContain("fl0 suggests building TST-2")

    // The agent sees each candidate whole, and the rest of the board for what's done.
    expect(prompts[0]).toContain("Print only the outcome.")
    expect(prompts[0]).toContain("Undo and redo")
  })

  it.each(["Yes", "ok"])("moves the ticket to Todo on a reply of %s, leaving its title alone, and drops the proposed label", async reply => {
    const { plan, end, answer, done } = setup(plan => bots(plan, "Add --quiet"), () => picks("TST-1"))
    expect(await done).toMatchObject({ status: "waiting" })

    expect(await answer(reply)).toMatchObject({ status: "succeeded" })
    expect(plan.issues[0]).toMatchObject({ title: "Add --quiet", columnId: TODO, labelIds: [] })
    expect(retitles(plan)).toEqual([])
    expect(end()).toEqual({ id: "end-moved", outcome: "succeeded", reason: "TST-1 to Todo, on Alex's yes" })
  })

  it("saves an edited title to the ticket before moving it to Todo", async () => {
    const { plan, end, answer, done } = setup(plan => bots(plan, "Add --quiet"), () => picks("TST-1"))
    expect(await done).toMatchObject({ status: "waiting" })

    expect(await answer("title: Add --quiet to fl0 run")).toMatchObject({ status: "succeeded" })
    expect(plan.issues[0]).toMatchObject({ title: "Add --quiet to fl0 run", columnId: TODO, labelIds: [] })
    const updates = plan.calls.filter(c => c.tool === "update_issue").map(c => c.args)
    const titled = updates.findIndex(a => a.title === "Add --quiet to fl0 run")
    expect(titled).toBeGreaterThan(-1)
    expect(updates.findIndex(a => a.columnId === TODO)).toBeGreaterThan(titled)
    expect(end()?.id).toBe("end-moved")
  })

  it("keeps the ticket's title when the title is cleared", async () => {
    const { plan, answer, done } = setup(plan => bots(plan, "Add --quiet"), () => picks("TST-1"))
    expect(await done).toMatchObject({ status: "waiting" })

    expect(await answer("title:")).toMatchObject({ status: "succeeded" })
    expect(plan.issues[0]).toMatchObject({ title: "Add --quiet", columnId: TODO })
  })

  it("offers the board's own title to edit, not the agent's wording of it", async () => {
    const { question, done } = setup(plan => bots(plan, "Add --quiet to run"), () => picks("TST-1"))

    expect(await done).toMatchObject({ status: "waiting" })
    expect(question()!.msg).toContain("- title: Title (now: Add --quiet to run)")
  })

  it.each(["no", "move: no\ntitle: Something else"])("parks the ticket on a no (%j), leaving it in the Backlog with its title", async reply => {
    const { plan, end, answer, done } = setup(plan => bots(plan, "Add --quiet"), () => picks("TST-1"))
    expect(await done).toMatchObject({ status: "waiting" })

    expect(await answer(reply)).toMatchObject({ status: "succeeded" })
    expect(plan.issues[0]).toMatchObject({ title: "Add --quiet", columnId: BACKLOG, labelIds: [PARKED] })
    expect(retitles(plan)).toEqual([])
    expect(end()?.id).toBe("end-parked")
  })

  it("drops the proposed label when no one answers in a day, leaving the ticket in the Backlog", async () => {
    const { plan, end, engine, runId, done } = setup(plan => bots(plan, "Add --quiet"), () => picks("TST-1"))
    expect(await done).toMatchObject({ status: "waiting" })
    expect(flowJson.nodes.find((n: { id: string }) => n.id === "ask").timeoutMin).toBe(24 * 60)

    expect(await engine.timeout(runId, "ask")).toMatchObject({ status: "succeeded" })
    expect(plan.issues[0]).toMatchObject({ columnId: BACKLOG, labelIds: [] })
    expect(end()?.id).toBe("end-no-answer")
  })

  it("offers only fl0-bot's unblocked, unparked Backlog tickets", async () => {
    const { prompts, done } = setup(plan => {
      bots(plan, "the bot's")
      plan.add({ title: "the person's", columnId: BACKLOG, delegateUserId: "u-person" })
      bots(plan, "parked", { labelIds: [PARKED] })
      plan.block(plan.add({ title: "blocker", columnId: 102 }), bots(plan, "blocked"))
    })

    expect(await done).toMatchObject({ status: "succeeded" })
    const candidates = prompts[0]!.split("The whole board")[0]!
    expect(candidates).toContain("the bot's")
    expect(candidates).not.toMatch(/"title":"(the person's|parked|blocked)"/)
  })

  it("asks nothing when the agent picks nothing, and ends with its reason", async () => {
    const { plan, rc, end, done } = setup(plan => bots(plan, "M3: Scale up"), () => ({ key: "", title: "", why: "Only a milestone is left." }))

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(end()).toMatchObject({ id: "end-none", reason: "Only a milestone is left." })
    expect(plan.issues[0]).toMatchObject({ columnId: BACKLOG, labelIds: [] })
    expect(rc.messages).toEqual([])
  })

  it("asks nothing when the agent names a ticket that isn't a candidate", async () => {
    const { plan, rc, end, done } = setup(
      plan => {
        bots(plan, "a candidate")
        plan.add({ title: "someone else's", columnId: BACKLOG })
      },
      () => picks("TST-2"),
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(end()?.id).toBe("end-none")
    expect(plan.issues[1]!.labelIds).toEqual([])
    expect(rc.messages).toEqual([])
  })

  it("doesn't ask the agent while Todo holds a ticket", async () => {
    const { prompts, end, done } = setup(plan => {
      plan.add({ title: "one", columnId: TODO })
      bots(plan, "waiting")
    })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(end()?.id).toBe("end-busy")
    expect(prompts).toEqual([])
  })

  it("asks the agent when Todo holds only research, and never offers research", async () => {
    const { prompts, done } = setup(plan => {
      plan.add({ title: "a question in Todo", columnId: TODO, typeId: 302 })
      bots(plan, "a question in the Backlog", { typeId: 302 })
      bots(plan, "waiting")
    })
    await done

    expect(prompts).toHaveLength(1)
    const candidates = prompts[0]!.split("The whole board")[0]!
    expect(candidates).toContain("waiting")
    expect(candidates).not.toContain("a question in the Backlog")
  })

  // FL0-182: fl0-ticket-to-pr skips a blocked Todo ticket, so counting it as work waiting stalls the board until its blocker is Done.
  // Known failure until a person makes `room` read Todo with readyIssues in flows/fl0-pick-next.json (runs can't write flows/); drop `.fails` then.
  it.fails("asks the agent when Todo holds only a blocked ticket", async () => {
    const { prompts, end, done } = setup(plan => {
      plan.block(plan.add({ title: "blocker", columnId: 102 }), plan.add({ title: "blocked", columnId: TODO }))
      bots(plan, "waiting")
    })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(end()?.id).not.toBe("end-busy")
    expect(prompts).toHaveLength(1)
  })

  it("doesn't ask again while an earlier pick waits for its answer", async () => {
    const { prompts, end, done } = setup(plan => {
      bots(plan, "asked about", { labelIds: [PROPOSED] })
      bots(plan, "waiting")
    })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(end()?.id).toBe("end-busy")
    expect(prompts).toEqual([])
  })

  it("doesn't ask the agent when the Backlog has nothing for fl0-bot", async () => {
    const { prompts, end, done } = setup(plan => plan.add({ title: "the person's", columnId: BACKLOG }))

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(end()).toMatchObject({ id: "end-empty", reason: "nothing in the Backlog is handed to fl0-bot and unblocked" })
    expect(prompts).toEqual([])
  })
})
