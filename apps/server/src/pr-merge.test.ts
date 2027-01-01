import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type GhResult, type GithubOptions, createGithub, createItsaplan, withoutMarkers } from "@fl0/adapters"
import { fakePlan } from "@fl0/adapters/testing"
import { Engine, type Executor, MemoryEventLog, StoreExecutor, SubflowExecutor, type Workspaces, basicExecutors } from "@fl0/engine"
import { commandOf, Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-pr-merge.json", import.meta.url), "utf8"))
const restackJson = JSON.parse(readFileSync(new URL("../../../flows/pr-restack.json", import.meta.url), "utf8"))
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
  base?: string
  state?: string
  commit?: string
  permission?: string
  update?: "merged" | "conflicts"
  // How many times main has moved by the end of the checks, one round after another.
  mainMoves?: number
  resolved?: boolean
  checksExit?: number
  merge?: GhResult[]
  review?: "APPROVED" | "CHANGES_REQUESTED"
  delegate?: string | null
  // The numbers of the open PRs stacked on this one, and of those GitHub won't read.
  stacked?: number[]
  unreadable?: number[]
  real?: RealGit
}

// A clone the scripts and the push really run git in, and what happens while a node runs.
type RealGit = { gitBase: string; workspace: string; onChecks: (round: number) => void; onResolve: () => void }

// The real Flow and store nodes on a stubbed gh and git; the scripts, the checks gate and the agent answer by node id, unless the test brings real git.
function setup(o: Setup = {}) {
  const plan = fakePlan()
  plan.add({ title: "Add a --quiet flag", columnId: 105, delegateUserId: o.delegate === null ? null : "u-bot" })
  const ghCalls: string[][] = []
  const gitCalls: string[][] = []
  let checked = 0
  const merges = [...(o.merge ?? [ok({ sha: "m1", merged: true })])]
  const app = { token: async () => "ghs_test", identity: async () => ({ name: "fl0-app[bot]", email: "1+fl0-app[bot]@users.noreply.github.com" }) }
  const pr = {
    number: 7, title: "TST-1 Add a --quiet flag", html_url: "https://github.com/moonthug/fl0/pull/7", state: o.state ?? "open", merged: false,
    mergeable: o.mergeable === undefined ? true : o.mergeable, user: { login: o.author ?? "fl0-app[bot]" },
    head: { ref: "fl0/tst-1", sha: o.real ? o.commit! : "abc1234" }, base: { ref: o.base ?? "main" },
  }
  const github = createGithub({
    repo: "moonthug/fl0",
    app: app as unknown as NonNullable<GithubOptions["app"]>,
    ...(o.real && { gitBase: o.real.gitBase }),
    git: async (args, env) => {
      gitCalls.push(args)
      if (o.real) {
        const { status, stdout, stderr } = spawnSync("git", args, { encoding: "utf8", env: { ...process.env, ...env } })

        return { exitCode: status ?? 1, stdout, stderr }
      }

      return { exitCode: 0, stdout: "", stderr: "" }
    },
    gh: async args => {
      ghCalls.push(args)
      const line = args.join(" ")
      if (line.startsWith("repo view")) return ok({ nameWithOwner: "moonthug/fl0", defaultBranchRef: { name: "main" } })
      if (line === "api repos/moonthug/fl0/pulls/7") return ok(pr)
      if (line.startsWith("api repos/moonthug/fl0/collaborators/")) return ok({ permission: o.permission ?? "write" })
      if (line.startsWith("pr list")) return ok((o.stacked ?? []).map(number => ({ number, title: "TST-2 Use it", url: "u", headRefName: `fl0/stacked-${number}`, baseRefName: "fl0/tst-1", state: "OPEN", isDraft: false, author: { login: "app/fl0-app" } })))
      const stacked = (o.stacked ?? []).find(number => line === `api repos/moonthug/fl0/pulls/${number}`)
      if (stacked && !o.unreadable?.includes(stacked)) return ok({ ...pr, number: stacked, title: "Use it", head: { ref: `fl0/stacked-${stacked}`, sha: "5ac0000" }, base: { ref: "fl0/tst-1" } })
      if (line.startsWith("api --method PATCH")) return ok({})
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
      o.real?.onResolve()

      return { kind: "finished", output: { resolved: o.resolved ?? true, summary: "cli.ts: kept both flags" } }
    },
  }
  const script: Executor<"script"> = {
    run: async (node, ctx, signal) => {
      ran.push(node.id)
      scripts[node.id] = commandOf(node).map(part => renderTemplate(part, ctx.data))
      if (o.real) return basicExecutors.script!.run(node, ctx, signal)

      const answers: Record<string, string> = {
        update: o.update ?? "merged",
        behind: checked <= (o.mainMoves ?? 0) ? "moved" : "current",
        head: "def5678",
      }

      return { kind: "finished", output: { exitCode: 0, stdout: answers[node.id] ?? "", durationMs: 1 } }
    },
  }
  const gate: Executor<"gate"> = {
    run: async node => {
      ran.push(node.id)
      checked++
      o.real?.onChecks(checked)

      return { kind: "finished", output: { exitCode: o.checksExit ?? 0, stdout: "1 test failed: quiet.test.ts", durationMs: 1 } }
    },
  }
  const workspaces: Workspaces = {
    open: async ({ runId }) => ({ type: "worktree", path: o.real?.workspace ?? mkdtempSync(join(tmpdir(), `fl0-${runId}-`)), branch: "fl0/merge-r1", base: "abc", baseRef: "origin/main", baseCommit: "abc" }),
    close: async () => ({ removed: true }),
  }

  const log = new MemoryEventLog()
  const subflow = new SubflowExecutor({ flows: id => (id === "pr-restack" ? Flow.parse(restackJson) : undefined), engine: () => engine, log })
  const engine: Engine = new Engine({ log, workspaces, sleep: async () => {}, executors: { ...basicExecutors, agent, script, gate, store: new StoreExecutor(adapters), subflow } })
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

  it("doesn't merge a stacked PR into its blocker's branch, says why on it, and leaves its ticket where it is", async () => {
    const { plan, mergeCalls, pushes, comments, done } = setup({ base: "fl0/tst-0" })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(mergeCalls()).toEqual([])
    expect(pushes()).toEqual([])
    expect(comments()).toEqual([expect.stringMatching(/stacked on `fl0\/tst-0`, not on main[\s\S]*Approve it again then/)])
    expect(plan.issues[0]!.columnId).toBe(105)
  })

  it("says nothing on a stacked PR approved by someone who couldn't merge it", async () => {
    const { comments, done } = setup({ base: "fl0/tst-0", permission: "read" })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(comments()).toEqual([])
  })

  it("lists the PRs stacked on it before the merge, as GitHub then deletes the branch and moves them, and brings each onto main", async () => {
    const { plan, ghCalls, pushes, done } = setup({ stacked: [8, 9] })
    const at = (start: string) => ghCalls.findIndex(c => c.join(" ").startsWith(start))

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ghCalls[at("pr list")]!.join(" ")).toContain("--base fl0/tst-1")
    expect(at("pr list")).toBeLessThan(at("api --method PUT"))
    expect(at("api --method PUT")).toBeLessThan(at("api --method PATCH"))
    expect(ghCalls.filter(c => c[2] === "PATCH").map(c => c.slice(3))).toEqual([8, 9].map(n => [`repos/moonthug/fl0/pulls/${n}`, "-f", "base=main"]))
    expect(pushes().map(c => c.at(-1))).toEqual(["HEAD:refs/heads/fl0/stacked-8", "HEAD:refs/heads/fl0/stacked-9"])
    expect(plan.issues[0]!.columnId).toBe(SHIPPED)
  })

  it("still brings the others onto main when one stacked PR fails, then fails the Run saying so", async () => {
    const { plan, pushes, done } = setup({ stacked: [8, 9], unreadable: [8] })

    expect(await done).toEqual({ status: "failed", reason: "merged, but 1 of the pull requests stacked on it couldn't be brought onto main" })
    expect(pushes().map(c => c.at(-1))).toEqual(["HEAD:refs/heads/fl0/stacked-9"])
    expect(plan.issues[0]!.columnId).toBe(SHIPPED)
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

  it("merges main into a conflicting PR as fl0's GitHub App, checks it, pushes it and merges the updated head", async () => {
    const { plan, ran, scripts, mergeCalls, pushes, done } = setup({ mergeable: false })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ran).toEqual(["branch", "update", "confirm", "checks", "behind", "head"])
    expect(scripts.branch!.slice(-2)).toEqual(["fl0/tst-1", "abc1234"])
    expect(scripts.update!.slice(-2)).toEqual(["fl0-app[bot]", "1+fl0-app[bot]@users.noreply.github.com"])
    expect(pushes()).toHaveLength(1)
    expect(pushes()[0]).toContain("HEAD:refs/heads/fl0/tst-1")
    expect(mergeCalls()[0]).toContain("sha=def5678")
    expect(plan.issues[0]!.columnId).toBe(SHIPPED)
  })

  it("never pushes with force, nor rewrites the branch", async () => {
    const { pushes, done } = setup({ mergeable: false, mainMoves: 1 })
    await done

    expect(pushes().flat().filter(arg => /force|^\+/.test(arg))).toEqual([])
    const pushNodes = flowJson.nodes.filter((n: { op?: string }) => n.op === "push")
    expect(pushNodes).toHaveLength(1)
    expect(pushNodes[0].args).not.toHaveProperty("force")
    expect(flowJson.nodes.filter((n: { cmd?: string[]; script?: string }) => /\brebase\b|--amend|--force/.test(n.cmd?.join(" ") ?? n.script ?? ""))).toEqual([])
  })

  it.each([1, 3])("brings the branch up to date again each time main moves during the checks, %i in all, then merges", async mainMoves => {
    const { ran, pushes, mergeCalls, comments, plan, done } = setup({ mergeable: false, mainMoves })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ran).toEqual(["branch", ...Array(mainMoves + 1).fill(["update", "confirm", "checks", "behind"]).flat(), "head"])
    expect(pushes()).toHaveLength(1)
    expect(mergeCalls()).toHaveLength(1)
    expect(comments()).toEqual([])
    expect(plan.issues[0]!.columnId).toBe(SHIPPED)
  })

  it("stops when main has moved again after three more rounds, says a new approval will try again, and pushes nothing", async () => {
    const { ran, pushes, mergeCalls, comments, plan, done } = setup({ mergeable: false, mainMoves: Infinity })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ran.filter(id => id === "checks")).toHaveLength(4)
    expect(pushes()).toEqual([])
    expect(mergeCalls()).toEqual([])
    expect(comments()).toEqual([expect.stringMatching(/Main kept moving[\s\S]*Nothing was pushed[\s\S]*Approve it again/)])
    expect(plan.issues[0]!.columnId).toBe(105)
  })

  it("has an agent resolve conflicts git can't, keeping both sides, before the checks", async () => {
    const { ran, prompts, mergeCalls, done } = setup({ mergeable: false, update: "conflicts" })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ran).toEqual(["branch", "update", "resolve", "confirm", "checks", "behind", "head"])
    expect(prompts[0]).toMatch(/PR #7, "TST-1 Add a --quiet flag"/)
    expect(prompts[0]).toMatch(/both main's change and the PR's change survive/)
    expect(prompts[0]).toContain('user.name="fl0-app[bot]"')
    expect(prompts[0]).not.toMatch(/rebase/)
    expect(mergeCalls()).toHaveLength(1)
  })

  it("says so on the PR, neither pushes nor merges, and fails the run when the agent can't resolve the conflicts", async () => {
    const { ran, pushes, mergeCalls, comments, plan, done } = setup({ mergeable: false, update: "conflicts", resolved: false })

    expect(await done).toEqual({ status: "failed", reason: "the agent couldn't resolve the conflicts" })
    expect(ran).toEqual(["branch", "update", "resolve"])
    expect(pushes()).toEqual([])
    expect(mergeCalls()).toEqual([])
    expect(comments()[0]).toMatch(/couldn't resolve safely:\n\ncli.ts: kept both flags/)
    expect(plan.issues[0]!.columnId).toBe(105)
  })

  it("says so on the PR, neither pushes nor merges, and fails the run when the checks fail after merging main in", async () => {
    const { pushes, mergeCalls, comments, done } = setup({ mergeable: false, checksExit: 1 })

    expect(await done).toEqual({ status: "failed", reason: "the checks failed after merging main in" })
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
    expect(mergeCalls()).toHaveLength(4)
    expect(comments()).toEqual([expect.stringMatching(/^fl0 couldn't act on this review: merge: .*Head branch was modified/)])
  })

  it("merges on a retry after a passing server error", async () => {
    const { mergeCalls, plan, done } = setup({ merge: [fail("gh: Server Error (HTTP 500)"), ok({ sha: "m1", merged: true })] })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(mergeCalls()).toHaveLength(2)
    expect(plan.issues[0]!.columnId).toBe(SHIPPED)
  })

  // The Flow's own scripts and the push op on real git, with a bare repo as GitHub.
  describe("on real git", () => {
    const APP = { name: "fl0-app[bot]", email: "1+fl0-app[bot]@users.noreply.github.com" }
    let dir: string
    let origin: string
    let workspace: string
    let other: string
    let approved: string
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
    const commit = (cwd: string, file: string, text: string, message: string) => {
      writeFileSync(join(cwd, file), text)
      git(cwd, "add", file)
      git(cwd, "commit", "-q", "-m", message)
    }
    const moveMain = (file: string, text = "x\n") => {
      commit(other, file, text, `Someone else's ${file}`)
      git(other, "push", "-q", "origin", "main")
    }
    const branchOnGithub = () => git(origin, "rev-parse", "refs/heads/fl0/tst-1")
    const contains = (ref: string, sha: string) => git(origin, "merge-base", sha, ref) === sha

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "fl0-pr-merge-"))
      writeFileSync(join(dir, "gitconfig"), `[user]\n\tname = ${APP.name}\n\temail = ${APP.email}\n[init]\n\tdefaultBranch = main\n`)
      vi.stubEnv("GIT_CONFIG_GLOBAL", join(dir, "gitconfig"))
      vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1")
      origin = join(dir, "moonthug", "fl0.git")
      workspace = join(dir, "workspace")
      other = join(dir, "other")
      mkdirSync(join(dir, "moonthug"))
      git(dir, "init", "-q", "--bare", origin)
      git(dir, "clone", "-q", origin, other)
      commit(other, "a.txt", "one\n", "first")
      git(other, "push", "-q", "origin", "main")

      git(other, "checkout", "-q", "-b", "fl0/tst-1")
      commit(other, "a.txt", "one, from the PR\n", "TST-1 Add a --quiet flag")
      git(other, "push", "-q", "origin", "fl0/tst-1")
      approved = git(other, "rev-parse", "HEAD")

      git(other, "checkout", "-q", "main")
      moveMain("a.txt", "one, from main\n")
      git(dir, "clone", "-q", origin, workspace)
      git(workspace, "checkout", "-q", "-b", "fl0/merge-r1")
    })
    afterEach(() => rmSync(dir, { recursive: true, force: true }))

    const run = (onChecks: RealGit["onChecks"], onResolve = () => commit(workspace, "a.txt", "one, from both\n", "Merge main")) =>
      setup({ mergeable: false, commit: approved, real: { gitBase: dir, workspace, onChecks, onResolve } })

    it("adds main's new commits to the branch when main moves during the checks, and merges a head that has them", async () => {
      const { ran, mergeCalls, done } = run(round => { if (round === 1) moveMain("b.txt") })

      expect(await done).toMatchObject({ status: "succeeded" })
      expect(ran).toEqual(["branch", "update", "resolve", "confirm", "checks", "behind", "update", "confirm", "checks", "behind", "head"])
      expect(contains("refs/heads/fl0/tst-1", approved)).toBe(true)
      expect(contains("refs/heads/fl0/tst-1", git(origin, "rev-parse", "main"))).toBe(true)
      expect(git(origin, "show", "fl0/tst-1:a.txt")).toBe("one, from both")
      expect(mergeCalls()[0]).toContain(`sha=${branchOnGithub()}`)
    })

    it("leaves the PR's commits as they were when main never stands still", async () => {
      const { mergeCalls, comments, done } = run(round => moveMain(`${round}.txt`))

      expect(await done).toMatchObject({ status: "succeeded" })
      expect(branchOnGithub()).toBe(approved)
      expect(mergeCalls()).toEqual([])
      expect(comments()).toHaveLength(1)
    })

    it("has the agent resolve again when what main gained conflicts too", async () => {
      const { ran, done } = run(round => { if (round === 1) moveMain("a.txt", "two, from main\n") })

      expect(await done).toMatchObject({ status: "succeeded" })
      expect(ran.filter(id => id === "resolve")).toHaveLength(2)
      expect(contains("refs/heads/fl0/tst-1", approved)).toBe(true)
      expect(contains("refs/heads/fl0/tst-1", git(origin, "rev-parse", "main"))).toBe(true)
    })

    it.each([
      ["left the merge uncommitted", () => {}, /merge of main was never committed/],
      ["aborted the merge", () => void git(workspace, "merge", "--abort"), /merge of main was never committed/],
      ["left a fix out of the merge", () => {
        commit(workspace, "a.txt", "one, from both\n", "Merge main")
        writeFileSync(join(workspace, "a.txt"), "one, fixed\n")
      }, /changes were left out of the merge[\s\S]*a\.txt/],
    ] as [string, () => void, RegExp][])("stops before the checks when the agent says it resolved the conflicts but %s", async (_, onResolve, said) => {
      const { ran, mergeCalls, comments, done } = run(() => {}, onResolve)

      expect((await done).status).toBe("failed")
      expect(ran).toEqual(["branch", "update", "resolve", "confirm"])
      expect(branchOnGithub()).toBe(approved)
      expect(mergeCalls()).toEqual([])
      expect(comments()).toEqual([expect.stringMatching(said)])
    })

    it("stops when the PR's head moved since it was approved", async () => {
      git(other, "checkout", "-q", "fl0/tst-1")
      commit(other, "c.txt", "c\n", "One more")
      git(other, "push", "-q", "origin", "fl0/tst-1")
      const { ran, comments, done } = run(() => {})

      expect((await done).status).toBe("failed")
      expect(ran).toEqual(["branch"])
      expect(comments()).toEqual([expect.stringMatching(/head moved since it was approved/)])
    })
  })
})
