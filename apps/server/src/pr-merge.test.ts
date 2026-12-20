import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type GhResult, type GithubOptions, createGithub, createItsaplan, withoutMarkers } from "@fl0/adapters"
import { fakePlan } from "@fl0/adapters/testing"
import { Engine, type Executor, MemoryEventLog, StoreExecutor, type Workspaces, basicExecutors } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-pr-merge.json", import.meta.url), "utf8"))
const ok = (value: unknown): GhResult => ({ exitCode: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" })
const fail = (stderr: string): GhResult => ({ exitCode: 1, stdout: "", stderr })
const SHIPPED = 103
const READY = 101
const REVIEW = {
  state: "CHANGES_REQUESTED", url: "https://github.com/moonthug/fl0/pull/7#pullrequestreview-1", body: "Errors must still print.", author: { login: "alex" },
  comments: { nodes: [{ path: "apps/server/src/cli.ts", line: 40, originalLine: 40, body: "This hides errors too." }] },
}

type Setup = {
  mergeable?: boolean | null
  author?: string
  state?: string
  commit?: string
  permission?: string
  rebase?: "rebased" | "conflicts"
  resolved?: boolean
  checksExit?: number
  merge?: GhResult[]
  review?: "APPROVED" | "CHANGES_REQUESTED"
  delegate?: string | null
}

// The real Flow and store nodes on a stubbed gh and git; the rebase script, the checks gate and the agent answer by node id.
function setup(o: Setup = {}) {
  const plan = fakePlan()
  plan.add({ title: "Add a --quiet flag", columnId: 105, delegateUserId: o.delegate === null ? null : "u-bot" })
  const ghCalls: string[][] = []
  const gitCalls: string[][] = []
  const merges = [...(o.merge ?? [ok({ sha: "m1", merged: true })])]
  const app = { token: async () => "ghs_test", identity: async () => ({ name: "fl0-app[bot]", email: "1+fl0-app[bot]@users.noreply.github.com" }) }
  const pr = {
    number: 7, title: "TST-1 Add a --quiet flag", html_url: "https://github.com/moonthug/fl0/pull/7", state: o.state ?? "open", merged: false,
    mergeable: o.mergeable === undefined ? true : o.mergeable, user: { login: o.author ?? "fl0-app[bot]" },
    head: { ref: "fl0/tst-1", sha: "abc1234" }, base: { ref: "main" },
  }
  const github = createGithub({
    repo: "moonthug/fl0",
    app: app as unknown as NonNullable<GithubOptions["app"]>,
    git: async args => {
      gitCalls.push(args)

      return { exitCode: 0, stdout: "", stderr: "" }
    },
    gh: async args => {
      ghCalls.push(args)
      const line = args.join(" ")
      if (line.startsWith("repo view")) return ok({ nameWithOwner: "moonthug/fl0", defaultBranchRef: { name: "main" } })
      if (line === "api repos/moonthug/fl0/pulls/7") return ok(pr)
      if (line.startsWith("api repos/moonthug/fl0/collaborators/")) return ok({ permission: o.permission ?? "write" })
      if (line.startsWith("api --method PUT repos/moonthug/fl0/pulls/7/merge")) return merges.length > 1 ? merges.shift()! : merges[0]!
      if (line.startsWith("api graphql")) return ok({ data: { node: REVIEW } })
      if (line.startsWith("api --paginate --slurp repos/moonthug/fl0/issues/7/comments")) return ok([[]])
      if (line.startsWith("api --method POST repos/moonthug/fl0/issues/7/comments")) return ok({ id: 1, html_url: "https://github.com/moonthug/fl0/pull/7#c1" })

      return fail(`unstubbed ${line}`)
    },
  })
  const adapters = { github, itsaplan: createItsaplan({ client: async () => plan.client }) }

  const ran: string[] = []
  const scripts: Record<string, string[]> = {}
  const prompts: string[] = []
  const agent: Executor<"agent"> = {
    run: async (node, ctx) => {
      ran.push(node.id)
      prompts.push(renderTemplate(node.prompt, ctx.data))

      return { kind: "finished", output: { resolved: o.resolved ?? true, summary: "cli.ts: kept both flags" } }
    },
  }
  const script: Executor<"script"> = {
    run: async (node, ctx) => {
      ran.push(node.id)
      scripts[node.id] = node.cmd.map(part => renderTemplate(part, ctx.data))
      const stdout = node.id === "rebase" ? (o.rebase ?? "rebased") : node.id === "head" ? "def5678" : ""

      return { kind: "finished", output: { exitCode: 0, stdout, durationMs: 1 } }
    },
  }
  const gate: Executor<"gate"> = {
    run: async node => {
      ran.push(node.id)

      return { kind: "finished", output: { exitCode: o.checksExit ?? 0, stdout: "1 test failed: quiet.test.ts", durationMs: 1 } }
    },
  }
  const workspaces: Workspaces = {
    open: async ({ runId }) => ({ type: "worktree", path: mkdtempSync(join(tmpdir(), `fl0-${runId}-`)), branch: "fl0/merge-r1", base: "abc", baseRef: "origin/main", baseCommit: "abc" }),
    close: async () => ({ removed: true }),
  }

  const log = new MemoryEventLog()
  const engine = new Engine({ log, workspaces, sleep: async () => {}, executors: { ...basicExecutors, agent, script, gate, store: new StoreExecutor(adapters) } })
  const trigger = { number: 7, url: pr.html_url, head: "fl0/tst-1", reviewId: "r1", state: o.review ?? "APPROVED", author: "alex", body: "", commit: o.commit ?? "abc1234" }
  const done = engine.run(engine.start(Flow.parse(flowJson), trigger))

  const mergeCalls = () => ghCalls.filter(c => c[2] === "PUT")
  const comments = () => ghCalls.filter(c => c[2] === "POST").map(c => withoutMarkers(c.find(a => a.startsWith("body="))!.slice(5)))
  const pushes = () => gitCalls.filter(c => c.includes("push"))

  return { plan, adapters, ghCalls, ran, scripts, prompts, done, mergeCalls, comments, pushes }
}

describe("fl0-pr-merge", () => {
  // A run sets FL0_GITHUB_ACCOUNT or FL0_GITHUB_APP_* for its gates, which would send the stub gh calls it doesn't answer.
  beforeEach(() => {
    for (const name of ["FL0_GITHUB_SIGN_COMMITS", "FL0_GITHUB_ACCOUNT", "FL0_GITHUB_APP_ID", "FL0_GITHUB_APP_KEY", "FL0_GITHUB_APP_INSTALLATION"]) vi.stubEnv(name, "")
  })
  afterEach(() => vi.unstubAllEnvs())

  it("isn't started by the reviews fl0 posts on its own PRs, only by a person's", async () => {
    vi.useFakeTimers()
    try {
      const review = (id: string, login: string, state: string) => ({ id, author: { login }, state, body: "", submittedAt: "2026-12-17T12:00:00Z", commit: { oid: "abc1234" } })
      const reviews: unknown[] = []
      const github = createGithub({
        repo: "moonthug/fl0",
        app: null,
        gh: async args => ok(args[0] === "pr" ? [{ number: 7, url: "u", headRefName: "fl0/tst-1", headRefOid: "abc1234", reviews, statusCheckRollup: [] }] : { nameWithOwner: "moonthug/fl0" }),
      })
      const { event, config } = flowJson.nodes.find((n: { id: string }) => n.id === "approved")
      const trigger = github.triggers[event]!
      const fired: unknown[] = []
      const stop = trigger.watch(trigger.config.parse(config), payload => void fired.push(payload))
      await vi.advanceTimersByTimeAsync(0)

      reviews.push(review("r1", "fl0-app", "COMMENTED"), review("r2", "alex", "APPROVED"))
      await vi.advanceTimersByTimeAsync(60_000)
      stop()

      expect(fired).toMatchObject([{ reviewId: "r2", author: "alex" }])
    } finally {
      vi.useRealTimers()
    }
  })

  it("validates against the real adapters", () => {
    const { adapters } = setup()

    expect(validateFlow(flowJson, { adapters })).toMatchObject({ ok: true })
  })

  it("starts on an approving review, or one asking for changes", () => {
    expect(flowJson.nodes[0]).toMatchObject({ adapter: "github", event: "pr.review", config: { states: "APPROVED,CHANGES_REQUESTED" } })
  })

  describe("on changes requested", () => {
    const changes = (o: Setup = {}) => setup({ review: "CHANGES_REQUESTED", ...o })
    const ticketComments = (plan: ReturnType<typeof fakePlan>) => plan.calls.filter(c => c.tool === "add_comment").map(c => withoutMarkers(c.args.body as string))

    it("puts the review, with its line comments, on fl0-bot's ticket and moves the ticket back to Todo for Ticket to PR", async () => {
      const { plan, mergeCalls, pushes, comments, ran, done } = changes()

      expect(await done).toMatchObject({ status: "succeeded" })
      expect(ticketComments(plan)).toEqual([
        "**Review of PR #7: changes requested by alex**\nhttps://github.com/moonthug/fl0/pull/7\n\nErrors must still print.\n\n**`apps/server/src/cli.ts` line 40:** This hides errors too.\n\nfl0 reworks the PR from this review in the same branch and PR.",
      ])
      expect(plan.issues[0]!.columnId).toBe(READY)
      expect(mergeCalls()).toEqual([])
      expect(pushes()).toEqual([])
      expect(comments()).toEqual([])
      expect(ran).toEqual([])
    })

    it.each([
      ["a reviewer without write access", { permission: "read" }],
      ["a PR fl0 didn't open", { author: "someone" }],
      ["a closed PR", { state: "closed" }],
      ["a ticket delegated to no one, which a person reworks", { delegate: null }],
    ] as [string, Setup][])("leaves alone %s", async (_, o) => {
      const { plan, mergeCalls, done } = changes(o)

      expect(await done).toMatchObject({ status: "succeeded" })
      expect(ticketComments(plan)).toEqual([])
      expect(plan.issues[0]!.columnId).toBe(105)
      expect(mergeCalls()).toEqual([])
    })
  })

  it("squash-merges a clean PR at the approved commit, then moves its ticket to Done", async () => {
    const { plan, ran, mergeCalls, pushes, comments, done } = setup()

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(mergeCalls()).toEqual([[
      "api", "--method", "PUT", "repos/moonthug/fl0/pulls/7/merge", "-f", "merge_method=squash", "-f", "sha=abc1234", "-f", "commit_title=TST-1 Add a --quiet flag (#7)",
    ]])
    expect(plan.issues[0]!.columnId).toBe(SHIPPED)
    expect(ran).toEqual([])
    expect(pushes()).toEqual([])
    expect(comments()).toEqual([])
  })

  it("rebases a conflicting PR as fl0's GitHub App, checks it, force-pushes it and merges the rebased head", async () => {
    const { plan, ran, scripts, mergeCalls, pushes, done } = setup({ mergeable: false })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ran).toEqual(["rebase", "checks", "head"])
    expect(scripts.rebase!.slice(-4)).toEqual(["fl0/tst-1", "abc1234", "fl0-app[bot]", "1+fl0-app[bot]@users.noreply.github.com"])
    expect(pushes()).toHaveLength(1)
    expect(pushes()[0]).toEqual(expect.arrayContaining(["HEAD:refs/heads/fl0/tst-1", "--force-with-lease=refs/heads/fl0/tst-1:"]))
    expect(mergeCalls()[0]).toContain("sha=def5678")
    expect(plan.issues[0]!.columnId).toBe(SHIPPED)
  })

  it("has an agent resolve conflicts git can't, keeping both sides, before the checks", async () => {
    const { ran, prompts, mergeCalls, done } = setup({ mergeable: false, rebase: "conflicts" })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ran).toEqual(["rebase", "resolve", "checks", "head"])
    expect(prompts[0]).toMatch(/PR #7, "TST-1 Add a --quiet flag"/)
    expect(prompts[0]).toMatch(/both main's change and the PR's change survive/)
    expect(prompts[0]).toContain('user.name="fl0-app[bot]"')
    expect(mergeCalls()).toHaveLength(1)
  })

  it("says so on the PR, neither pushes nor merges, and fails the run when the agent can't resolve the conflicts", async () => {
    const { ran, pushes, mergeCalls, comments, plan, done } = setup({ mergeable: false, rebase: "conflicts", resolved: false })

    expect(await done).toEqual({ status: "failed", reason: "the agent couldn't resolve the conflicts" })
    expect(ran).toEqual(["rebase", "resolve"])
    expect(pushes()).toEqual([])
    expect(mergeCalls()).toEqual([])
    expect(comments()[0]).toMatch(/couldn't resolve safely:\n\ncli.ts: kept both flags/)
    expect(plan.issues[0]!.columnId).toBe(105)
  })

  it("says so on the PR, neither pushes nor merges, and fails the run when the checks fail after the rebase", async () => {
    const { pushes, mergeCalls, comments, done } = setup({ mergeable: false, checksExit: 1 })

    expect(await done).toEqual({ status: "failed", reason: "the checks failed after the rebase" })
    expect(pushes()).toEqual([])
    expect(mergeCalls()).toEqual([])
    expect(comments()[0]).toMatch(/typecheck, tests or validate failed[\s\S]*1 test failed: quiet.test.ts/)
  })

  it.each([
    ["an approval of an older commit", { commit: "0ld0000" }],
    ["a reviewer without write access", { permission: "read" }],
    ["a PR fl0 didn't open", { author: "someone" }],
    ["a closed PR", { state: "closed" }],
  ] as [string, Setup][])("ignores %s", async (_, o) => {
    const { mergeCalls, comments, pushes, ran, plan, done } = setup(o)

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(mergeCalls()).toEqual([])
    expect(comments()).toEqual([])
    expect(pushes()).toEqual([])
    expect(ran).toEqual([])
    expect(plan.issues[0]!.columnId).toBe(105)
  })

  it("retries a merge GitHub fails on, then says why on the PR when it keeps failing", async () => {
    const refused = fail("gh: Head branch was modified. Review and try the merge again. (HTTP 409)")
    const { mergeCalls, comments, done } = setup({ merge: [fail("gh: Server Error (HTTP 500)"), refused] })

    expect((await done).status).toBe("failed")
    expect(mergeCalls()).toHaveLength(3)
    expect(comments()).toEqual([expect.stringMatching(/^fl0 couldn't act on this review: merge: .*Head branch was modified/)])
  })

  it("merges on a retry after a passing server error", async () => {
    const { mergeCalls, plan, done } = setup({ merge: [fail("gh: Server Error (HTTP 500)"), ok({ sha: "m1", merged: true })] })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(mergeCalls()).toHaveLength(2)
    expect(plan.issues[0]!.columnId).toBe(SHIPPED)
  })
})
