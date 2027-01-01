import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Adapter, type GhResult, OpRefused, createGithub, createItsaplan, defineAdapter } from "@fl0/adapters"
import { fakePlan } from "@fl0/adapters/testing"
import { Flow, validateFlow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"
import { Engine } from "../engine.ts"
import { MemoryEventLog } from "../events.ts"
import { SharedFolder } from "../workspaces.ts"
import { basicExecutors } from "./basic.ts"
import { StoreExecutor } from "./store.ts"

const at = { x: 0, y: 0 }
const ok = (value: unknown): GhResult => ({ exitCode: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" })

// A GitHub with no open PRs, which opens #42 and reports one passing check.
function stubGithub() {
  const calls: string[][] = []
  const github = createGithub({
    repo: "acme/widgets",
    gh: async args => {
      calls.push(args)
      const line = args.join(" ")
      if (line.startsWith("repo view")) return ok({ nameWithOwner: "acme/widgets" })
      if (line.startsWith("pr list")) return ok([])
      if (line.startsWith("api repos/acme/widgets/compare/")) return ok({ ahead_by: 1 })
      if (line.startsWith("pr create")) return ok("https://github.com/acme/widgets/pull/42\n")
      if (line.startsWith("pr checks")) return ok([{ name: "test", workflow: "ci", state: "SUCCESS", bucket: "pass", link: "l" }])
      return { exitCode: 1, stdout: "", stderr: `unstubbed ${line}` }
    },
  })

  return { github, calls }
}

function run(flowJson: unknown, adapters: Record<string, Adapter>, trigger: unknown = {}) {
  const log = new MemoryEventLog()
  const workspace = mkdtempSync(join(tmpdir(), "fl0-store-"))
  const engine = new Engine({ log, sleep: async () => {}, executors: { ...basicExecutors, store: new StoreExecutor(adapters) }, workspaces: new SharedFolder(workspace) })
  const flow = Flow.parse(flowJson)
  const runId = engine.start(flow, trigger)

  return { log, runId, workspace, done: engine.run(runId) }
}

const outputs = (log: MemoryEventLog, runId: string) =>
  Object.fromEntries(log.read(runId).flatMap(e => (e.kind === "node.finished" ? [[e.nodeId, e.output]] : [])))

// Store nodes one after another, from a trigger to an End.
const chain = (nodes: Record<string, unknown>[]) => ({
  id: "store-test", name: "Store test", version: 1, policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
    ...nodes.map(n => ({ type: "store", label: "Store", ...at, ...n })),
    { id: "end", type: "end", label: "End", ...at },
  ],
  edges: [...nodes, { id: "end" }].map((n, i) => ({ id: `e${i}`, from: { node: i ? nodes[i - 1]!.id : "start", port: "out" }, to: { node: n.id, port: "in" } })),
})

describe("StoreExecutor", () => {
  // A Flow run sets FL0_GITHUB_ACCOUNT or FL0_GITHUB_APP_* for its gates, which would send the stub gh an auth call it doesn't answer.
  beforeEach(() => {
    for (const name of ["FL0_GITHUB_SIGN_COMMITS", "FL0_GITHUB_ACCOUNT", "FL0_GITHUB_APP_ID", "FL0_GITHUB_APP_KEY", "FL0_GITHUB_APP_INSTALLATION"]) vi.stubEnv(name, "")
  })
  afterEach(() => vi.unstubAllEnvs())

  it("runs a flow of GitHub and itsaplan store nodes, each reading the ones before it", async () => {
    const plan = fakePlan()
    plan.add({ title: "Fix the thing" })
    const { github, calls } = stubGithub()
    const adapters = { github, itsaplan: createItsaplan({ client: async () => plan.client }) }
    const flow = chain([
      { id: "board-start", adapter: "itsaplan", op: "moveIssue", args: { key: "{{trigger.issue.key}}", column: "In Progress" } },
      { id: "pr", adapter: "github", op: "openPullRequest", args: { head: "{{trigger.branch}}", title: "{{trigger.issue.key}}: fix" } },
      { id: "checks", adapter: "github", op: "readChecks", args: { number: "{{nodes.pr.output.number}}" } },
      { id: "note", adapter: "itsaplan", op: "comment", args: { key: "{{trigger.issue.key}}", body: "{{nodes.pr.output.url}} is {{nodes.checks.output.state}}" } },
    ])

    expect(validateFlow(flow, { adapters })).toEqual({ ok: true, flow: expect.anything(), warnings: [] })
    const { log, runId, done } = run(flow, adapters, { issue: { key: "TST-1" }, branch: "fl0/TST-1" })

    expect(await done).toEqual({ status: "succeeded", reason: undefined })
    const out = outputs(log, runId)
    expect(out.pr).toEqual({ number: 42, url: "https://github.com/acme/widgets/pull/42", created: true })
    expect(out.checks).toMatchObject({ state: "pass" })
    expect(calls.find(c => c[1] === "create")).toContain("fl0/TST-1")
    expect(calls.find(c => c[1] === "checks")).toContain("42")
    expect(plan.issues[0]!.columnId).toBe(102)
    expect(plan.calls.find(c => c.tool === "add_comment")!.args.body).toBe(`https://github.com/acme/widgets/pull/42 is pass\n\n<!-- fl0:${runId}:note:0 -->`)
  })

  const echo = (connect = async () => {}) => defineAdapter({
    id: "echo",
    connect,
    triggers: {},
    ops: {
      say: {
        input: z.object({ text: z.string().min(1), times: z.coerce.number().int().default(1) }),
        output: z.object({ said: z.string() }),
        run: async ({ text, times }: { text: string; times: number }) => ({ said: text.repeat(times) }),
      },
      lie: { input: z.object({}), output: z.object({ said: z.string() }), run: async () => ({ said: 1 }) },
      hang: { input: z.object({}), output: z.object({}), run: () => new Promise(() => {}) },
    },
  })

  const failure = (log: MemoryEventLog, runId: string) => log.read(runId).find(e => e.kind === "node.failed")

  it("fails the node with the op's own words when args don't parse", async () => {
    const { log, runId, done } = run(chain([{ id: "s", adapter: "echo", op: "say", args: { text: "hi", times: "lots" } }]), { echo: echo() })

    expect((await done).status).toBe("failed")
    expect(failure(log, runId)).toMatchObject({ reason: expect.stringMatching(/^echo\.say args: times: /) })
  })

  it("leaves out an arg whose template renders empty, so the default applies", async () => {
    const { log, runId, done } = run(chain([{ id: "s", adapter: "echo", op: "say", args: { text: "hi", times: "{{trigger.missing}}" } }]), { echo: echo() })

    expect((await done).status).toBe("succeeded")
    expect(outputs(log, runId).s).toEqual({ said: "hi" })
  })

  it("renders {{run.workspace}} to the path of the run's workspace", async () => {
    const { log, runId, workspace, done } = run(chain([{ id: "s", adapter: "echo", op: "say", args: { text: "{{run.workspace}}" } }]), { echo: echo() })

    expect((await done).status).toBe("succeeded")
    expect(outputs(log, runId).s).toEqual({ said: workspace })
  })

  it("fails the node when the op returns something its output schema rejects", async () => {
    const { log, runId, done } = run(chain([{ id: "s", adapter: "echo", op: "lie" }]), { echo: echo() })

    expect((await done).status).toBe("failed")
    expect(failure(log, runId)).toMatchObject({ reason: expect.stringContaining("echo.lie returned: said:") })
  })

  it("fails a node naming an adapter or op that isn't registered", async () => {
    const a = run(chain([{ id: "s", adapter: "nope", op: "say" }]), { echo: echo() })
    const b = run(chain([{ id: "s", adapter: "echo", op: "shout" }]), { echo: echo() })
    await Promise.all([a.done, b.done])

    expect(failure(a.log, a.runId)).toMatchObject({ reason: 'no adapter "nope"', cause: "adapter" })
    expect(failure(b.log, b.runId)).toMatchObject({ reason: 'adapter "echo" has no op "shout"' })
  })

  it("connects each adapter once, however many of its nodes run", async () => {
    let connects = 0
    const adapters = { echo: echo(async () => void connects++) }
    const { done } = run(chain([
      { id: "a", adapter: "echo", op: "say", args: { text: "a" } },
      { id: "b", adapter: "echo", op: "say", args: { text: "b" } },
    ]), adapters)

    expect((await done).status).toBe("succeeded")
    expect(connects).toBe(1)
  })

  // An op that records the key and signal of each call, and can fail its first attempt.
  const keyed = (calls: { key: string; signal: AbortSignal }[], failFirst = false) => defineAdapter({
    id: "keyed",
    connect: async () => {},
    triggers: {},
    ops: {
      note: {
        effect: "keyed",
        input: z.object({}),
        output: z.object({}),
        run: async (_input: unknown, opts: { key: string; signal: AbortSignal }) => {
          calls.push(opts)
          if (failFirst && calls.length === 1) throw new Error("timed out")
          return {}
        },
      },
    },
  })

  it("hands the op the same key, runId:nodeId:visit, on each attempt of one visit", async () => {
    const calls: { key: string; signal: AbortSignal }[] = []
    const { runId, done } = run(chain([{ id: "s", adapter: "keyed", op: "note", retry: { maxAttempts: 2, intervalSec: 0 } }]), { keyed: keyed(calls, true) })

    expect((await done).status).toBe("succeeded")
    expect(calls.map(c => c.key)).toEqual([`${runId}:s:0`, `${runId}:s:0`])
  })

  it("hands the op the next key when an Edge brings the run back to the node", async () => {
    const calls: { key: string; signal: AbortSignal }[] = []
    const flow = {
      id: "store-loop", name: "Store loop", version: 1, policy: { budgetUsd: 1 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "s", type: "store", label: "Store", adapter: "keyed", op: "note", ...at },
        { id: "end", type: "end", label: "End", ...at },
      ],
      edges: [
        { id: "in", from: { node: "start", port: "out" }, to: { node: "s", port: "in" } },
        { id: "again", from: { node: "s", port: "out" }, to: { node: "s", port: "in" }, when: "edges.again.traversals < 1", maxTraversals: 1 },
        { id: "out", from: { node: "s", port: "out" }, to: { node: "end", port: "in" }, when: "edges.again.traversals >= 1" },
      ],
    }
    const { runId, done } = run(flow, { keyed: keyed(calls) })

    expect((await done).status).toBe("succeeded")
    expect(calls.map(c => c.key)).toEqual([`${runId}:s:0`, `${runId}:s:1`])
  })

  it("aborts the signal it handed the op when the node is aborted", async () => {
    let handed: AbortSignal | undefined
    const adapter = defineAdapter({ id: "slow", connect: async () => {}, triggers: {}, ops: {
      hang: { effect: "read", input: z.object({}), output: z.object({}), run: (_input: unknown, { signal }: { signal: AbortSignal }) => ((handed = signal), new Promise(() => {})) },
    } })
    const controller = new AbortController()
    const node = { id: "s", type: "store" as const, label: "S", adapter: "slow", op: "hang", args: {}, join: "any" as const, ...at }
    const result = new StoreExecutor({ slow: adapter }).run(node, { runId: "r", data: { run: { id: "r" }, trigger: {}, nodes: {} }, workspace: "/", policy: { budgetUsd: 1, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] }, remainingUsd: 1 }, controller.signal)
    await vi.waitFor(() => expect(handed).toBeDefined())
    controller.abort()

    expect(await result).toEqual({ kind: "failed", reason: "aborted", cause: "adapter" })
    expect(handed!.aborted).toBe(true)
  })

  it("posts one GitHub comment, carrying the run's key, when the comment's first attempt fails after GitHub took it", async () => {
    const comments: { id: number; body: string; html_url: string }[] = []
    const github = createGithub({
      repo: "acme/widgets",
      gh: async args => {
        const line = args.join(" ")
        if (line.startsWith("repo view")) return ok({ nameWithOwner: "acme/widgets" })
        if (line === "api --paginate --slurp repos/acme/widgets/issues/7/comments?per_page=100") return ok([comments])
        if (line.startsWith("api --method POST repos/acme/widgets/issues/7/comments")) {
          const comment = { id: 100 + comments.length, body: args.at(-1)!.replace(/^body=/, ""), html_url: `https://github.com/acme/widgets/issues/7#issuecomment-${100 + comments.length}` }
          comments.push(comment)
          // GitHub took the first comment, but its answer never came back.
          return comments.length === 1 ? { exitCode: 1, stdout: "", stderr: "gh: Bad Gateway (HTTP 502)" } : ok(comment)
        }
        return { exitCode: 1, stdout: "", stderr: `unstubbed ${line}` }
      },
    })
    const flow = chain([{ id: "note", adapter: "github", op: "comment", args: { number: "7", body: "Done" }, retry: { maxAttempts: 3, intervalSec: 0 } }])
    const { log, runId, done } = run(flow, { github })

    expect((await done).status).toBe("succeeded")
    expect(log.read(runId).filter(e => e.kind === "node.retrying")).toHaveLength(1)
    expect(comments).toHaveLength(1)
    expect(comments[0]!.body).toContain(`<!-- fl0:${runId}:note:0 -->`)
    expect(outputs(log, runId).note).toEqual({ id: 100, url: "https://github.com/acme/widgets/issues/7#issuecomment-100" })
  })

  it("fails a refused op with cause adapter:refused, and a thrown one still through the engine as adapter", async () => {
    const refusing = defineAdapter({
      id: "refusing", connect: async () => {}, triggers: {},
      ops: {
        no: { input: z.object({}), output: z.object({}), run: async () => { throw new OpRefused("nothing to do") } },
        boom: { input: z.object({}), output: z.object({}), run: async () => { throw new Error("503") } },
      },
    })
    const executor = new StoreExecutor({ refusing })
    const ctx = { runId: "r", data: {} } as never
    const node = (op: string) => ({ id: "s", type: "store", label: "S", adapter: "refusing", op, args: {}, ...at }) as never

    expect(await executor.run(node("no"), ctx, new AbortController().signal)).toEqual({ kind: "failed", cause: "adapter:refused", reason: "nothing to do" })
    await expect(executor.run(node("boom"), ctx, new AbortController().signal)).rejects.toThrow("503")

    const { log, runId, done } = run(chain([{ id: "s", adapter: "refusing", op: "boom" }]), { refusing })
    expect((await done).status).toBe("failed")
    expect(failure(log, runId)).toMatchObject({ cause: "adapter", reason: expect.stringContaining("503") })
  })

  it("makes one attempt at opening a PR for a branch with no commits ahead of its base, even with a retry policy", async () => {
    const calls: string[] = []
    const github = createGithub({
      repo: "acme/widgets",
      gh: async args => {
        const line = args.join(" ")
        calls.push(line)
        if (line.startsWith("repo view")) return ok({ nameWithOwner: "acme/widgets" })
        if (line.startsWith("pr list")) return ok([])
        if (line.startsWith("api repos/acme/widgets/compare/")) return ok({ ahead_by: 0 })
        return { exitCode: 1, stdout: "", stderr: `unstubbed ${line}` }
      },
    })
    const flow = chain([{ id: "pr", adapter: "github", op: "openPullRequest", args: { head: "fl0/TST-1", title: "t" }, retry: { maxAttempts: 3, intervalSec: 0 } }])
    const { log, runId, done } = run(flow, { github })

    expect((await done).status).toBe("failed")
    const events = log.read(runId)
    expect(events.filter(e => e.kind === "node.started" && e.nodeId === "pr")).toHaveLength(1)
    expect(events.some(e => e.kind === "node.retrying")).toBe(false)
    expect(failure(log, runId)).toMatchObject({ nodeId: "pr", cause: "adapter:refused", reason: "github: fl0/TST-1 has no commits that main lacks, so there is nothing to open a pull request for" })
    expect(calls.filter(c => c.startsWith("api repos/acme/widgets/compare/"))).toHaveLength(1)
    expect(calls.some(c => c.startsWith("pr create"))).toBe(false)
  })

  it("stops waiting on an op when the run is aborted", async () => {
    const executor = new StoreExecutor({ echo: echo() })
    const controller = new AbortController()
    const node = { id: "s", type: "store" as const, label: "S", adapter: "echo", op: "hang", args: {}, join: "any" as const, ...at }
    const result = executor.run(node, { runId: "r", data: { run: { id: "r" }, trigger: {}, nodes: {} }, workspace: "/", policy: { budgetUsd: 1, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] }, remainingUsd: 1 }, controller.signal)
    controller.abort()

    expect(await result).toEqual({ kind: "failed", reason: "aborted", cause: "adapter" })
  })
})
