import { readFileSync } from "node:fs"
import { createGithub, createItsaplan, withoutMarkers, type GhResult } from "@fl0/adapters"
import { fakePlan } from "@fl0/adapters/testing"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, StoreExecutor, basicExecutors, type Executor, type RunEvent, type Workspaces } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Fl0Config } from "./config/config.ts"
import { createFl0 } from "./fl0-adapter/index.ts"
import { FlowSwitch } from "./flow-switch.ts"
import { FlowFolder } from "./flows.ts"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/run-doctor.json", import.meta.url), "utf8"))
const ok = (value: unknown): GhResult => ({ exitCode: 0, stdout: JSON.stringify(value), stderr: "" })
const at = { x: 0, y: 0 }

const widgets = Flow.parse({
  id: "widgets", name: "Widgets", version: 1, policy: { budgetUsd: 5 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
    { id: "checks", type: "gate", label: "Checks", cmd: ["true"], ...at },
    { id: "done", type: "end", label: "Done", ...at },
    { id: "red", type: "end", label: "Red", outcome: "failed", reason: "the checks failed", ...at },
  ],
  edges: [{ id: "s-c", from: { node: "start", port: "out" }, to: { node: "checks", port: "in" } }, { id: "c-d", from: { node: "checks", port: "pass" }, to: { node: "done", port: "in" } }, { id: "c-r", from: { node: "checks", port: "fail" }, to: { node: "red", port: "in" } }],
})

type Started = Partial<Extract<RunEvent, { kind: "run.started" }>>

// The real Flow, its trigger and its store Nodes, over a database, a stubbed gh and a fake board; the agent is a stand-in.
async function setup() {
  const plan = fakePlan()
  plan.add({ title: "Add a --quiet flag", columnId: 105 })
  const posted: string[][] = []
  const github = createGithub({
    repo: "acme/widgets",
    app: null,
    gh: async args => {
      const line = args.join(" ")
      if (line.startsWith("repo view")) return ok({ nameWithOwner: "acme/widgets", defaultBranchRef: { name: "main" } })
      if (line.startsWith("api --paginate --slurp repos/acme/widgets/issues/41/comments")) return ok([[]])
      if (line.startsWith("api --method POST repos/acme/widgets/issues/41/comments")) {
        posted.push(args)

        return ok({ id: 1, html_url: "https://github.com/acme/widgets/pull/41#c1" })
      }

      return { exitCode: 1, stdout: "", stderr: `unstubbed ${line}` }
    },
  })

  const db = openDb(":memory:")
  const log = new SqliteEventLog(db)
  const versions = new FlowVersions(db)
  versions.see(widgets, { source: "file" })
  const fl0 = createFl0({ open: () => ({ log, versions, flows: new FlowFolder("/nowhere"), switches: new FlowSwitch(db) }), secrets: () => [] })
  const adapters = { github, fl0, itsaplan: createItsaplan({ client: async () => plan.client }) }

  const prompts: string[] = []
  const agent: Executor<"agent"> = {
    run: async (node, ctx) => {
      prompts.push(renderTemplate(node.prompt, ctx.data))

      return { kind: "finished", output: { node: "checks", cause: "quiet.test.ts expects no output.", evidence: "1 test failed: quiet.test.ts", fix: "Print nothing when --quiet is given, as samlee or sam@example.com can say." } }
    },
  }
  const workspaces: Workspaces = {
    open: async () => ({ type: "worktree", path: process.cwd(), branch: "fl0/run-doctor", base: "abc", baseRef: "origin/main", baseCommit: "abc" }),
    close: async () => ({ removed: true }),
  }
  const engine = new Engine({ log, workspaces, executors: { ...basicExecutors, agent, store: new StoreExecutor(adapters) } })
  const flow = Flow.parse(flowJson)

  // Stands in for the watcher's maxRuns queue: Runs wait here until let through.
  let hold: Promise<void> | undefined
  const queueUntil = (until: Promise<void>) => void (hold = until)

  const doctored: Promise<{ status: string }>[] = []
  const { event, config } = flowJson.nodes[0]
  const trigger = fl0.triggers[event]!
  const stop = trigger.watch(trigger.config.parse(config), payload => {
    const done = Promise.resolve(hold).then(() => engine.run(engine.start(flow, trigger.payload.parse(payload))))
    doctored.push(done)

    return done
  }, undefined, { flowId: flow.id })
  await vi.advanceTimersByTimeAsync(0)

  // A Run of widgets whose gate went red, ended as given.
  const ends = (runId: string, started: Started, status: "failed" | "stopped" | "succeeded" = "failed", reason = "the checks failed") => {
    log.append({ kind: "run.started", runId, flowId: "widgets", flowVersion: 1, trigger: {}, ...started })
    log.append({ kind: "node.started", runId, nodeId: "checks" })
    log.append({ kind: "node.log", runId, nodeId: "checks", entry: { kind: "output", stream: "stdout", text: "1 test failed: quiet.test.ts, says samlee" } })
    log.append({ kind: "node.finished", runId, nodeId: "checks", output: { exitCode: 1 }, port: "fail", costUsd: 0 })
    log.append({ kind: "run.finished", runId, status, reason })
  }
  const look = async () => {
    await vi.advanceTimersByTimeAsync(10_000)

    return (await Promise.all(doctored)).map(d => d.status)
  }
  const onTicket = () => plan.calls.filter(c => c.tool === "add_comment").map(c => withoutMarkers(c.args.body as string))
  const onPr = () => posted.map(c => withoutMarkers(c.find(a => a.startsWith("body="))!.slice(5)))

  return { adapters, log, prompts, ends, look, queueUntil, stop, onTicket, onPr }
}

const TICKET = { trigger: { issue: { key: "TST-1", title: "Add a --quiet flag" }, author: "samlee" } }
const PR = { trigger: { number: 41, head: "fix/quiet", author: "samlee" } }
const COMMENT = [
  "**Run doctor: a Run of `widgets` failed at `checks`**",
  "**Likely cause:** quiet.test.ts expects no output.",
  "**Evidence:**",
  "````text\n1 test failed: quiet.test.ts\n````",
  "**Suggested fix:** Print nothing when --quiet is given, as a person or a person can say.",
  "**Open where it failed:** `#/runs/run-0001?node=checks&attempt=1&part=process`, after fl0's address",
  "An agent's guess from Run `run-0001`, not an answer or a decision: check it before acting on it.",
].join("\n\n")

describe("run-doctor", () => {
  let s: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => {
    // A Run sets these for its gates, which would send the stub gh calls it doesn't answer.
    for (const name of ["FL0_GITHUB_ACCOUNT", "FL0_GITHUB_APP_ID", "FL0_GITHUB_APP_KEY", "FL0_GITHUB_APP_INSTALLATION"]) vi.stubEnv(name, "")
    // fl0's own address would add a url beside the link the tests expect.
    vi.stubEnv("FL0_URL", "")
    vi.useFakeTimers()
    s = await setup()
  })
  afterEach(() => {
    s.stop()
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it("validates against the real adapters, within $1 a Run and with an agent that can only read its own checkout", () => {
    expect(validateFlow(flowJson, { adapters: s.adapters })).toMatchObject({ ok: true })
    expect(flowJson.policy.budgetUsd).toBe(1)
    expect(flowJson.nodes.find((n: { type: string }) => n.type === "agent").tools).toEqual(["Read(./**)"])
  })

  it("starts on in this folder", () => {
    const { flowsOff } = Fl0Config.load({ cwd: new URL("../../..", import.meta.url).pathname, env: {} })

    expect(new FlowSwitch(undefined, flowsOff).enabled(flowJson.id)).toBe(true)
  })

  it("walks a failed Run to one comment on its ticket, with no person's name in what the agent wrote", async () => {
    s.ends("run-0001", TICKET)

    expect(await s.look()).toEqual(["succeeded"])
    // Its own ending starts nothing.
    expect(await s.look()).toHaveLength(1)
    expect(s.onTicket()).toEqual([COMMENT])
    expect(s.onPr()).toEqual([])
  })

  it("comments on the PR when the Run has no ticket", async () => {
    s.ends("run-0001", PR)

    expect(await s.look()).toEqual(["succeeded"])
    expect(s.onPr()).toEqual([COMMENT])
    expect(s.onTicket()).toEqual([])
  })

  it("is handed a link to the failed Node's last attempt, for its comment to point at", async () => {
    s.ends("run-0001", TICKET)
    await s.look()

    const doctor = s.log.runs({ flowId: flowJson.id })[0]!
    const started = s.log.read(doctor.id).find(e => e.kind === "run.started") as { trigger?: { run?: { failedAt?: unknown } } }
    expect(started.trigger?.run?.failedAt).toEqual({ node: "checks", attempt: 1, link: "#/runs/run-0001?node=checks&attempt=1&part=process" })
  })

  it("shows the agent the red gate's output, and no person's name", async () => {
    s.ends("run-0001", TICKET)
    await s.look()

    expect(s.prompts).toHaveLength(1)
    expect(s.prompts[0]).toContain("1 test failed: quiet.test.ts, says a person")
    expect(s.prompts[0]).not.toContain("samlee")
  })

  it.each([
    ["stopped by a person", TICKET, "stopped", "stopped by samlee"],
    ["failed because a person stopped its child Run", TICKET, "failed", "checks: child run 1 stopped: stopped by samlee"],
    ["that succeeded", TICKET, "succeeded", ""],
  ] as const)("isn't started by a Run %s", async (_, started, status, reason) => {
    s.ends("run-0001", started, status, reason)

    expect(await s.look()).toEqual([])
    expect([...s.onTicket(), ...s.onPr()]).toEqual([])
  })

  it("comments once on a Run retried and failed again while its first ending was queued", async () => {
    let letThrough!: () => void
    s.queueUntil(new Promise(resolve => void (letThrough = resolve)))
    s.ends("run-0001", TICKET)
    await vi.advanceTimersByTimeAsync(10_000)
    s.log.append({ kind: "run.retried", runId: "run-0001", from: "checks", by: "samlee" })
    s.log.append({ kind: "run.finished", runId: "run-0001", status: "failed", reason: "the checks failed" })
    await vi.advanceTimersByTimeAsync(10_000)
    letThrough()

    expect(await s.look()).toEqual(["succeeded", "succeeded"])
    expect(s.onTicket()).toHaveLength(1)
  })

  it("asks no agent about a Run that failed before any Node started", async () => {
    s.log.append({ kind: "run.started", runId: "run-0001", flowId: "widgets", flowVersion: 1, ...TICKET })
    s.log.append({ kind: "run.finished", runId: "run-0001", status: "failed", reason: "no workspace: git fetch failed" })

    expect(await s.look()).toEqual(["succeeded"])
    expect(s.prompts).toEqual([])
    expect(s.onTicket()).toEqual([])
  })

  it.each([
    ["with no ticket or PR", { trigger: { cron: "0 12 * * *" } }],
    ["that is a child Run, as its parent's ending is commented on", { ...TICKET, parent: { runId: "parent", nodeId: "sub" } }],
  ] as [string, Started][])("asks no agent and comments nothing for a Run %s", async (_, started) => {
    s.ends("run-0001", started)

    expect(await s.look()).toEqual(["succeeded"])
    expect(s.prompts).toEqual([])
    expect([...s.onTicket(), ...s.onPr()]).toEqual([])
  })
})
