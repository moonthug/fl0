import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "./engine.ts"
import { MemoryEventLog, type RunEvent, type Stamped } from "./events.ts"
import { AgentExecutor } from "./executors/agent.ts"
import { basicExecutors } from "./executors/basic.ts"
import { SubflowExecutor } from "./executors/subflow.ts"
import type { QueryFn } from "./providers/claude.ts"
import { FakeRunner, fakeFinished } from "./providers/fake.ts"
import type { Runners } from "./providers/runner.ts"
import { sessionTotalOf } from "./session-cost.ts"
import { SkillLibrary } from "./skills.ts"
import { RunState } from "./state.ts"
import { SharedFolder } from "./workspaces.ts"

type Ended = Extract<Stamped, { kind: "node.finished" | "node.failed" | "node.retrying" }>

// One attempt: what it spends, and how it ends. `zeroed` is a crash that reports no cost; `restarts` is a transcript that lost its total.
type Attempt = { adds: number; fails?: string; zeroed?: boolean; restarts?: boolean }

const at = { x: 0, y: 0 }
const start = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }

function flow(id: string, nodes: unknown[], edges: unknown[], budgetUsd = 100) {
  return Flow.parse({ id, name: id, version: 1, policy: { budgetUsd }, nodes: [start, ...nodes], edges })
}

const build = (more: Record<string, unknown> = {}) => ({ id: "build", type: "agent", label: "Build", prompt: "go", output: { type: "object" }, budgetUsd: 50, session: "resume", ...at, ...more })

const toBuild = { id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }

// build, sent back to itself `again` times.
const looped = (again: number, more: Record<string, unknown> = {}, budgetUsd?: number) =>
  flow("looped", [build(more)], again ? [toBuild, { id: "again", from: { node: "build", port: "out" }, to: { node: "build", port: "in" }, when: `edges.again.traversals < ${again}`, maxTraversals: again }] : [toBuild], budgetUsd)

describe("what a resumed session costs", () => {
  let log: MemoryEventLog
  let attempts: Attempt[]
  let budgets: (number | undefined)[]
  let resumed: (string | undefined)[]
  // How many attempts, from the first, are logged as fl0 did before it told an attempt's cost from its session's.
  let loggedBefore: number
  let flows: Record<string, Flow>

  beforeEach(() => {
    log = new MemoryEventLog()
    attempts = []
    budgets = []
    resumed = []
    loggedBefore = 0
    flows = {}
  })

  // Claude as the SDK documents it: each result carries the session's total, which its transcript keeps for the next resume.
  function claude(): QueryFn {
    const totals = new Map<string, number>()

    return async function* ({ options }: { options?: Options }) {
      const attempt = attempts[resumed.length]!
      const session = options?.resume ?? `s${resumed.length + 1}`
      resumed.push(options?.resume)
      budgets.push(options?.maxBudgetUsd)
      const total = (attempt.restarts ? 0 : (totals.get(session) ?? 0)) + attempt.adds
      totals.set(session, total)

      yield { type: "result", subtype: attempt.fails ?? "success", structured_output: { ok: true }, total_cost_usd: attempt.zeroed ? 0 : total, session_id: session } as SDKMessage
    }
  }

  function engine(runners?: Runners): Engine {
    const dir = mkdtempSync(join(tmpdir(), "fl0-session-cost-"))
    mkdirSync(join(dir, ".claude-plugin"))
    writeFileSync(join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name: "fl0" }))

    const append = log.append.bind(log)
    log.append = event => append(resumed.length <= loggedBefore ? asBefore(event) : event)

    const agent = new AgentExecutor({ library: new SkillLibrary(dir), query: claude(), runners })
    const subflow = new SubflowExecutor({ flows: id => flows[id], engine: () => made, log })
    const made: Engine = new Engine({ log, executors: { ...basicExecutors, agent, subflow }, workspaces: new SharedFolder(dir), sleep: async () => {} })

    return made
  }

  // An event of an old log: costUsd is the session's total, and node.failed names no session.
  function asBefore(event: RunEvent): RunEvent {
    if (event.kind !== "node.finished" && event.kind !== "node.failed" && event.kind !== "node.retrying") return event
    const { sessionUsd, ...old } = event as Ended & { sessionUsd?: number }
    if (sessionUsd !== undefined) old.costUsd = sessionUsd
    if (old.kind === "node.failed") delete (old as { sessionId?: string }).sessionId

    return old
  }

  const ended = (...runIds: string[]) => runIds.flatMap(id => log.read(id)).filter((e): e is Ended => (e.kind === "node.finished" || e.kind === "node.failed" || e.kind === "node.retrying") && e.nodeId === "build")
  const costs = (...runIds: string[]) => ended(...runIds).map(e => +(e.costUsd ?? 0).toFixed(6))

  async function run(f: Flow, e = engine()) {
    const runId = e.start(f, {})
    const outcome = await e.run(runId)

    return { e, runId, outcome, spentUsd: new RunState(f, runId, log.read(runId)).spentUsd }
  }

  async function retry(e: Engine, runId: string) {
    const retried = await e.retry(runId, { by: "someone" })
    if (retried.kind !== "retrying") throw new Error(JSON.stringify(retried))

    return retried.done
  }

  it("is charged once over later visits to the Node in one Run", async () => {
    attempts = [{ adds: 3 }, { adds: 1 }, { adds: 0.5 }]
    const { runId, spentUsd } = await run(looped(2))

    expect(resumed).toEqual([undefined, "s1", "s1"])
    expect(costs(runId)).toEqual([3, 1, 0.5])
    expect(spentUsd).toBeCloseTo(4.5)
  })

  it("leaves a Node that starts fresh on each visit as it was", async () => {
    attempts = [{ adds: 3 }, { adds: 1 }]
    const { runId } = await run(looped(1, { session: "fresh" }))

    expect(resumed).toEqual([undefined, undefined])
    expect(costs(runId)).toEqual([3, 1])
  })

  it("offers a resumed attempt all that is left of the Run's budget", async () => {
    attempts = [{ adds: 3 }, { adds: 1 }, { adds: 1 }]
    await run(looped(2, {}, 10))

    // $10, less the $1 a Run keeps in reserve, less what was really spent before each attempt.
    expect(budgets.map(b => +b!.toFixed(6))).toEqual([9, 6, 5])
  })

  describe("after an attempt that failed", () => {
    const retries = { maxAttempts: 3, on: ["agent:error_during_execution"] }

    it("leaves out what a retried attempt cost", async () => {
      attempts = [{ adds: 2, fails: "error_during_execution" }, { adds: 1, fails: "error_during_execution" }, { adds: 0.5 }]
      const { runId, spentUsd } = await run(looped(0, { retry: retries, session: "fresh" }))

      expect(ended(runId).map(e => e.kind)).toEqual(["node.retrying", "node.retrying", "node.finished"])
      expect(costs(runId)).toEqual([2, 1, 0.5])
      expect(spentUsd).toBeCloseTo(3.5)
    })

    it("leaves out what a failed attempt cost, once its Run is retried", async () => {
      attempts = [{ adds: 3 }, { adds: 2, fails: "error_max_turns" }, { adds: 1 }, { adds: 0.5 }]
      const { e, runId } = await run(looped(1))
      // A retry counts the Edge's traversals again from 0, so build runs twice more.
      await retry(e, runId)

      expect(resumed).toEqual([undefined, "s1", "s1", "s1"])
      expect(ended(runId).map(e => e.kind)).toEqual(["node.finished", "node.failed", "node.finished", "node.finished"])
      expect(costs(runId)).toEqual([3, 2, 1, 0.5])
      expect(ended(runId)[1]).toMatchObject({ sessionId: "s1", sessionUsd: 5 })
    })

    it("charges what a crash didn't report to the attempt after it, and never the turns before", async () => {
      attempts = [{ adds: 3 }, { adds: 0.2, fails: "error_during_execution", zeroed: true }, { adds: 1 }]
      const { runId } = await run(looped(1, { retry: retries }))

      expect(costs(runId)).toEqual([3, 0, 1.2])
    })
  })

  it("charges all of a total that started again lower, then what each attempt adds to that", async () => {
    attempts = [{ adds: 3 }, { adds: 1, restarts: true }, { adds: 0.5 }]
    const { runId } = await run(looped(2))

    expect(costs(runId)).toEqual([3, 1, 0.5])
  })

  describe("in child Runs of one subflow Node", () => {
    const work = (more: Record<string, unknown> = {}) => flow("work", [build(more)], [toBuild])
    const parent = (again: number) =>
      flow("parent", [{ id: "sub", type: "subflow", label: "Sub", flow: "work", ...at }], [{ id: "s-sub", from: { node: "start", port: "out" }, to: { node: "sub", port: "in" } }, { id: "again", from: { node: "sub", port: "out" }, to: { node: "sub", port: "in" }, when: `edges.again.traversals < ${again}`, maxTraversals: again }])
    const children = (runId: string) => log.children(runId).map(c => c.runId)

    it("is charged once, the parent Run's spend included", async () => {
      flows.work = work()
      attempts = [{ adds: 3 }, { adds: 1 }, { adds: 0.5 }]
      const { runId, spentUsd } = await run(parent(2))

      expect(resumed).toEqual([undefined, "s1", "s1"])
      expect(children(runId)).toHaveLength(3)
      expect(costs(...children(runId))).toEqual([3, 1, 0.5])
      expect(spentUsd).toBeCloseTo(4.5)
    })

    it("leaves out an attempt that failed in the child Run before it was retried", async () => {
      flows.work = work({ retry: { maxAttempts: 2, on: ["agent:error_during_execution"] } })
      attempts = [{ adds: 3 }, { adds: 2, fails: "error_during_execution" }, { adds: 1 }, { adds: 0.5 }]
      const { runId } = await run(parent(2))

      expect(costs(...children(runId))).toEqual([3, 2, 1, 0.5])
    })

    it("is charged properly from the first attempt after an old log's", async () => {
      flows.work = work()
      attempts = [{ adds: 3 }, { adds: 1 }, { adds: 0.5 }, { adds: 0.25 }]
      loggedBefore = 2
      const { runId } = await run(parent(3))

      // The first two are the running totals an old log holds, left as they are.
      expect(costs(...children(runId))).toEqual([3, 4, 0.5, 0.25])
    })
  })

  describe("carried on from an old log", () => {
    it("is charged properly from its next attempt", async () => {
      attempts = [{ adds: 3 }, { adds: 1 }, { adds: 0.5 }, { adds: 0.25 }]
      loggedBefore = 2
      const { runId } = await run(looped(3))

      expect(costs(runId)).toEqual([3, 4, 0.5, 0.25])
    })

    it("counts a failed attempt that names no session as the session it resumed", async () => {
      attempts = [{ adds: 3 }, { adds: 2, fails: "error_max_turns" }, { adds: 1 }, { adds: 0.5 }]
      loggedBefore = 2
      const { e, runId } = await run(looped(1))
      await retry(e, runId)

      expect(ended(runId)[1]).not.toHaveProperty("sessionId")
      expect(costs(runId)).toEqual([3, 5, 1, 0.5])
    })

    it("doesn't count a failed attempt that cost less than the session had already, as it can't have resumed it", () => {
      log.append({ kind: "node.finished", runId: "r", nodeId: "build", output: {}, costUsd: 3, sessionId: "s1" })
      log.append({ kind: "node.failed", runId: "r", nodeId: "build", reason: "broke", costUsd: 1 })

      expect(sessionTotalOf(log.read("r"), "s1")).toBe(3)
    })

    it("passes over a crash's zero to the total before it", async () => {
      attempts = [{ adds: 3 }, { adds: 0, fails: "error_max_turns", zeroed: true }, { adds: 1 }, { adds: 0.5 }]
      const { e, runId } = await run(looped(1))
      // As an old log has it: no session, no total, no cost.
      const failed = ended(runId)[1]! as Record<string, unknown>
      delete failed.sessionId
      delete failed.sessionUsd
      await retry(e, runId)

      expect(costs(runId)).toEqual([3, 0, 1, 0.5])
    })
  })

  it("takes nothing off a provider that reports each attempt's own cost", async () => {
    const chatgpt = new FakeRunner([{ result: fakeFinished({ ok: true }, 3, "t1") }, { result: fakeFinished({ ok: true }, 4, "t1") }])
    const { runId } = await run(looped(1, { provider: "chatgpt" }), engine({ chatgpt }))

    expect(chatgpt.requests.map(r => r.resume)).toEqual([undefined, "t1"])
    expect(costs(runId)).toEqual([3, 4])
  })
})
