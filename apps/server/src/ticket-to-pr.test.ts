import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type GhResult, createGithub, createItsaplan } from "@fl0/adapters"
import { fakePlan } from "@fl0/adapters/testing"
import { Engine, type Executor, MemoryEventLog, type NodeResult, StoreExecutor, type Workspaces, basicExecutors } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { describe, expect, it } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-ticket-to-pr.json", import.meta.url), "utf8"))
const ok = (value: unknown): GhResult => ({ exitCode: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" })

// The real Flow and store nodes; agents, scripts and gates are stand-ins that answer by node id.
function setup(agents: Record<string, (visit: number) => unknown>, gateExits: number[] = [0]) {
  const plan = fakePlan()
  const issue = plan.add({ title: "Add a --quiet flag", description: "fl0 run prints every event; --quiet prints only the outcome." })
  const ghCalls: string[][] = []
  const github = createGithub({
    repo: "moonthug/fl0",
    gh: async args => {
      ghCalls.push(args)
      const line = args.join(" ")
      if (line.startsWith("repo view")) return ok({ nameWithOwner: "moonthug/fl0" })
      if (line.startsWith("pr list")) return ok([])
      if (line.startsWith("pr create")) return ok("https://github.com/moonthug/fl0/pull/7\n")

      return { exitCode: 1, stdout: "", stderr: `unstubbed ${line}` }
    },
  })
  const adapters = { github, itsaplan: createItsaplan({ client: async () => plan.client }) }

  const visits: Record<string, number> = {}
  const commands: string[][] = []
  const prompts: Record<string, string[]> = {}
  const visit = (id: string) => (visits[id] = (visits[id] ?? 0) + 1)
  const agent: Executor<"agent"> = {
    run: async (node, ctx): Promise<NodeResult> => {
      ;(prompts[node.id] ??= []).push(renderTemplate(node.prompt, ctx.data))

      return { kind: "finished", output: agents[node.id]!(visit(node.id)), sessionId: ctx.runId }
    },
  }
  const script: Executor<"script"> = {
    run: async (node, ctx) => {
      commands.push(node.cmd.map(part => renderTemplate(part, ctx.data)))

      return { kind: "finished", output: { exitCode: 0, stdout: "", durationMs: 1 } }
    },
  }
  const gate: Executor<"gate"> = {
    run: async node => ({ kind: "finished", output: { exitCode: gateExits[visit(node.id) - 1] ?? 0, stdout: "1 test failed", durationMs: 1 } }),
  }
  const workspaces: Workspaces = {
    open: async ({ runId }) => ({ type: "worktree", path: mkdtempSync(join(tmpdir(), `fl0-${runId}-`)), branch: `fl0/${issue.identifier}`, base: "abc123" }),
    close: async () => ({ removed: true }),
  }

  const log = new MemoryEventLog()
  const engine = new Engine({ log, workspaces, executors: { ...basicExecutors, agent, script, gate, store: new StoreExecutor(adapters) } })
  const flow = Flow.parse(flowJson)
  const trigger = { issue: { key: issue.identifier, title: issue.title, description: issue.description } }
  const runId = engine.start(flow, trigger)

  return { plan, issue, ghCalls, visits, commands, prompts, adapters, done: engine.run(runId) }
}

describe("fl0-ticket-to-pr", () => {
  const clear = () => ({ clear: true, plan: "Add the flag in cli.ts and test it.", question: "" })
  const built = () => ({ summary: "Add --quiet to fl0 run", files: ["apps/server/src/cli.ts"] })
  const approve = () => ({ approved: true, findings: [], summary: "Matches the ticket." })
  const reject = () => ({ approved: false, findings: ["--quiet still prints node lines"], summary: "Not yet." })

  it("validates against the real adapters", () => {
    const { adapters } = setup({})

    expect(validateFlow(flowJson, { adapters })).toMatchObject({ ok: true })
  })

  it("takes a clear ticket to In Progress, builds it until the gates pass, pushes and links the PR", async () => {
    const { plan, issue, ghCalls, visits, commands, done } = setup({ triage: clear, build: built, review: approve }, [1, 0])

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits.build).toBe(2)
    expect(plan.issues[0]!.columnId).toBe(102)
    expect(commands.map(c => c[0])).toEqual(["pnpm", "sh"])
    expect(commands[1]).toContain(`${issue.identifier} Add a --quiet flag`)
    expect(ghCalls.find(c => c[1] === "create")).toEqual(expect.arrayContaining(["--head", `fl0/${issue.identifier}`, "--repo", "moonthug/fl0"]))
    expect(plan.calls.find(c => c.tool === "add_comment")!.args.body).toBe("Pull request: https://github.com/moonthug/fl0/pull/7")
  })

  it("sends a build the review rejects back to the builder, and opens the PR once it approves", async () => {
    const { visits, commands, ghCalls, prompts, done } = setup({ triage: clear, build: built, review: n => (n === 1 ? reject() : approve()) })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits).toMatchObject({ build: 2, review: 2 })
    expect(prompts.build![1]).toContain("--quiet still prints node lines")
    expect(commands.map(c => c[0])).toEqual(["pnpm", "sh"])
    expect(ghCalls.find(c => c[1] === "create")).toEqual(expect.arrayContaining(["--body", expect.stringContaining("Review: Matches the ticket.")]))
  })

  it("stops without pushing when the review keeps rejecting", async () => {
    const { visits, commands, ghCalls, done } = setup({ triage: clear, build: built, review: reject })

    expect(await done).toMatchObject({ status: "stuck", reason: expect.stringContaining("review-fail") })
    expect(visits).toMatchObject({ build: 3, review: 3 })
    expect(commands.map(c => c[0])).toEqual(["pnpm"])
    expect(ghCalls).toEqual([])
  })

  it("asks on the ticket and parks it in Backlog when triage finds it unclear", async () => {
    const { plan, ghCalls, visits, done } = setup({ triage: () => ({ clear: false, plan: "", question: "Quiet for errors too?" }), build: built })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits.build).toBeUndefined()
    expect(plan.issues[0]!.columnId).toBe(100)
    expect(plan.calls.find(c => c.tool === "add_comment")!.args.body).toContain("Quiet for errors too?")
    expect(ghCalls).toEqual([])
  })
})
