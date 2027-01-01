import { readFileSync } from "node:fs"
import { createItsaplan } from "@fl0/adapters"
import { fakePlan } from "@fl0/adapters/testing"
import { Engine, type Executor, MemoryEventLog, type NodeResult, StoreExecutor, type Workspaces, basicExecutors } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { describe, expect, it } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-research.json", import.meta.url), "utf8"))

// The real Flow and store nodes over a fake board; the research agent is a stand-in.
function setup(ideas: unknown[]) {
  const plan = fakePlan()
  plan.add({ title: "Undo, redo and auto layout", columnId: 103 })
  const adapters = { itsaplan: createItsaplan({ client: async () => plan.client }) }

  const prompts: string[] = []
  const agent: Executor<"agent"> = {
    run: async (node, ctx): Promise<NodeResult> => {
      prompts.push(renderTemplate(node.prompt, ctx.data))

      return { kind: "finished", output: { summary: "Looked at durable execution.", ideas }, sessionId: ctx.runId }
    },
  }
  const workspaces: Workspaces = { open: async () => ({ type: "shared", path: process.cwd() }), close: async () => ({ removed: false }) }

  const engine = new Engine({ log: new MemoryEventLog(), workspaces, executors: { ...basicExecutors, agent, store: new StoreExecutor(adapters) } })
  // The fake board is project TST, so the Flow's own project key is swapped for it.
  const flow = Flow.parse(JSON.parse(JSON.stringify(flowJson).replaceAll('"project":"FL0"', '"project":"TST"')))
  const runId = engine.start(flow, { firedAt: "2026-12-10T12:00:00.000Z", cron: "0 12 * * *" })

  return { plan, adapters, prompts, done: engine.run(runId) }
}

describe("fl0-research", () => {
  const idea = (title: string, labels: string[] = []) => ({ title, description: `Why ${title}.\n\n**Done when:** it works.`, labels })

  it("runs at noon every day and validates against the real adapters", () => {
    const { adapters } = setup([])

    expect(flowJson.nodes[0]).toMatchObject({ type: "trigger", source: "cron", cron: "0 12 * * *" })
    expect(validateFlow(flowJson, { adapters })).toMatchObject({ ok: true })
  })

  it("shows the agent the board, then files each idea in Todo as a research ticket, in an initiative of its own", async () => {
    const { plan, prompts, done } = setup([idea("Replay a run from its event log", ["engine"]), idea("Minimap of a run's progress", ["canvas"])])

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(prompts[0]).toContain("Undo, redo and auto layout")
    expect(prompts[0]).toContain("Today is 2026-12-10T12:00:00.000Z")

    const filed = plan.issues.slice(1)
    expect(filed.map(i => i.title)).toEqual(["Replay a run from its event log", "Minimap of a run's progress"])
    expect(filed.every(i => i.columnId === 101 && i.typeId === 302)).toBe(true)
    expect(plan.initiatives).toMatchObject(filed.map(i => ({ id: i.initiativeId, title: i.title, status: "proposed" })))
    expect(filed.map(i => i.labelIds.sort())).toEqual([[200, 203], [203, 204]])
  })

  it("shows the agent what was turned down before, so it isn't proposed again", async () => {
    const { plan, prompts, done } = setup([])
    plan.add({ title: "Voice control", columnId: 101, labelIds: [203, 207], archived: true })
    await done

    expect(prompts[0]).toMatch(/Voice control.*not-progressed/)
  })

  it("files nothing on a day with no new ideas", async () => {
    const { plan, done } = setup([])

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(plan.issues).toHaveLength(1)
  })
})
