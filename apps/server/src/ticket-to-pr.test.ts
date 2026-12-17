import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type GhResult, type GithubOptions, RocketChatClient, createGithub, createItsaplan, createRocketChat } from "@fl0/adapters"
import { fakePlan, fakeRocketChat } from "@fl0/adapters/testing"
import { Engine, type Executor, HumanExecutor, MemoryEventLog, type NodeResult, type RunOutcome, StoreExecutor, type Workspaces, basicExecutors, channelRegistry } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-ticket-to-pr.json", import.meta.url), "utf8"))
const POLL_SEC = 5
const DEFAULT_COMMENTS = [{ id: 1, body: "Errors still print under --quiet.", author: "alex", createdAt: "2026-12-10T12:00:00Z", replyTo: null }]
const UPLOADS = "https://uploads.github.com/repos/moonthug/fl0/releases/3/assets"
const DOWNLOADS = "https://github.com/moonthug/fl0/releases/download/review-screenshots-2026-12"
// Set by a test whose screenshot uploads fail every try.
const shots = { uploadFails: false, none: false, made: [] as unknown[] }
const ok = (value: unknown): GhResult => ({ exitCode: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" })

// The real Flow and store nodes; agents, scripts and gates are stand-ins that answer by node id.
function setup(agents: Record<string, (visit: number) => unknown>, gateExits: number[] = [0], changed = "apps/server/src/cli.ts\n", openPrs: unknown[] = [], comments = DEFAULT_COMMENTS) {
  const plan = fakePlan()
  const issue = plan.add({ title: "Add a --quiet flag", description: "fl0 run prints every event; --quiet prints only the outcome." })
  const ghCalls: string[][] = []
  // fl0's GitHub App, without a key or the network: it commits and pushes, and push hands git its token.
  const app = { token: async () => "ghs_test", identity: async () => ({ name: "fl0-app[bot]", email: "1+fl0-app[bot]@users.noreply.github.com" }) }
  const gitCalls: string[][] = []
  const github = createGithub({
    repo: "moonthug/fl0",
    // Upload tries wait between them; the test needn't.
    sleep: async () => {},
    app: app as unknown as NonNullable<GithubOptions["app"]>,
    git: async args => {
      gitCalls.push(args)

      return { exitCode: 0, stdout: "", stderr: "" }
    },
    gh: async args => {
      ghCalls.push(args)
      const line = args.join(" ")
      if (line.startsWith("repo view")) return ok({ nameWithOwner: "moonthug/fl0", defaultBranchRef: { name: "main" } })
      if (line.startsWith("pr list")) return ok(openPrs)
      if (line.startsWith("pr create")) return ok("https://github.com/moonthug/fl0/pull/7\n")
      if (line.startsWith("pr edit 7")) return ok("https://github.com/moonthug/fl0/pull/7\n")
      if (line.startsWith("api --method POST repos/moonthug/fl0/issues/7/comments")) return ok({ id: 1, html_url: "https://github.com/moonthug/fl0/pull/7#issuecomment-1" })
      // The month's screenshots pre-release: new on the first publish, then uploaded to.
      if (line.startsWith("api repos/moonthug/fl0/releases/tags/review-screenshots-")) return { exitCode: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }
      if (line.startsWith("api --method POST repos/moonthug/fl0/releases")) {
        shots.made.push(JSON.parse(readFileSync(args[args.indexOf("--input") + 1]!, "utf8")))

        return ok({ id: 3, upload_url: `${UPLOADS}{?name,label}`, assets: [] })
      }
      if (line.startsWith(`api --method POST ${UPLOADS}`)) {
        if (shots.uploadFails) return { exitCode: 1, stdout: "", stderr: "gh: Server Error (HTTP 502)" }
        const name = new URL(args[3]!).searchParams.get("name")!

        return ok({ name, browser_download_url: `${DOWNLOADS}/${name}` })
      }

      return { exitCode: 1, stdout: "", stderr: `unstubbed ${line}` }
    },
  })
  const rc = fakeRocketChat()
  rc.setName("alexId", "Alex")
  const rocketchat = createRocketChat({ client: async () => new RocketChatClient({ url: rc.url, userId: rc.userId, token: rc.token }, rc.fetch, rc.socket), onError: () => {} })
  const adapters = { github, itsaplan: createItsaplan({ client: async () => plan.client, pollIntervalSec: POLL_SEC }), rocketchat }
  const channels = channelRegistry(adapters)

  const visits: Record<string, number> = {}
  const commands: string[][] = []
  const scripts: string[] = []
  const prompts: Record<string, string[]> = {}
  const models: Record<string, string[]> = {}
  const visit = (id: string) => (visits[id] = (visits[id] ?? 0) + 1)
  const agent: Executor<"agent"> = {
    run: async (node, ctx): Promise<NodeResult> => {
      ;(prompts[node.id] ??= []).push(renderTemplate(node.prompt, ctx.data))
      ;(models[node.id] ??= []).push(renderTemplate(node.model ?? "", ctx.data))
      // The browser review saves a screenshot per round, as the real one does in .fl0/review/.
      if (node.id === "browser-review" && !shots.none) {
        mkdirSync(join(ctx.workspace, ".fl0/review"), { recursive: true })
        writeFileSync(join(ctx.workspace, `.fl0/review/r${(visits[node.id] ?? 0) + 1}-palette.png`), "png")
      }

      return { kind: "finished", output: agents[node.id]!(visit(node.id)), sessionId: ctx.runId }
    },
  }
  const script: Executor<"script"> = {
    run: async (node, ctx) => {
      commands.push(node.cmd.map(part => renderTemplate(part, ctx.data)))
      scripts.push(node.id)

      // The model picker is the Flow's real command, so its score-to-model mapping is what's tested.
      if (node.id === "model") {
        const [file, ...args] = commands.at(-1)!
        try {
          return { kind: "finished", output: { exitCode: 0, stdout: execFileSync(file!, args, { encoding: "utf8" }), durationMs: 1 } }
        } catch (error) {
          return { kind: "finished", output: { exitCode: (error as { status: number }).status, stdout: String((error as { stderr: string }).stderr), durationMs: 1 } }
        }
      }

      // The question counter prints its round, as the real one adds 1 to its last output.
      const stdout = node.id === "scope" ? changed : node.id === "asked" ? `${visit(node.id)}\n` : ""

      return { kind: "finished", output: { exitCode: 0, stdout, durationMs: 1 } }
    },
  }
  const gate: Executor<"gate"> = {
    run: async node => ({ kind: "finished", output: { exitCode: gateExits[visit(node.id) - 1] ?? 0, stdout: "1 test failed", durationMs: 1 } }),
  }
  const workspaces: Workspaces = {
    open: async ({ runId }) => ({ type: "worktree", path: mkdtempSync(join(tmpdir(), `fl0-${runId}-`)), branch: `fl0/${issue.identifier}`, base: "abc123", baseRef: "origin/main", baseCommit: "abc" }),
    close: async () => ({ removed: true }),
  }

  const log = new MemoryEventLog()
  const engine = new Engine({ log, workspaces, channels, executors: { ...basicExecutors, agent, script, gate, store: new StoreExecutor(adapters), human: new HumanExecutor(channels) } })
  const flow = Flow.parse(flowJson)
  const trigger = { issue: { key: issue.identifier, title: issue.title, description: issue.description, comments } }
  const runId = engine.start(flow, trigger)

  return { plan, rc, issue, gitCalls, ghCalls, visits, commands, scripts, prompts, models, adapters, engine, runId, done: engine.run(runId) }
}

describe("fl0-ticket-to-pr", () => {
  // A Flow run sets FL0_GITHUB_ACCOUNT or FL0_GITHUB_APP_* for its gates, which would send the stub gh an auth call it doesn't answer.
  beforeEach(() => {
    for (const name of ["FL0_GITHUB_SIGN_COMMITS", "FL0_GITHUB_ACCOUNT", "FL0_GITHUB_APP_ID", "FL0_GITHUB_APP_KEY", "FL0_GITHUB_APP_INSTALLATION"]) vi.stubEnv(name, "")
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    shots.uploadFails = false
    shots.none = false
    shots.made = []
  })

  const clear = () => ({ clear: true, plan: "Add the flag in cli.ts and test it.", question: "" })
  const built = () => ({ summary: "Add --quiet to fl0 run", files: ["apps/server/src/cli.ts"] })
  const approve = () => ({ approved: true, findings: [], summary: "Matches the ticket." })
  const reject = () => ({ approved: false, findings: ["--quiet still prints node lines"], summary: "Not yet." })

  it("validates against the real adapters", () => {
    const { adapters } = setup({})

    expect(validateFlow(flowJson, { adapters })).toMatchObject({ ok: true })
  })

  it("works the Todo queue for fl0-bot, two tickets at a time, instead of waiting for a ticket to be moved", () => {
    expect(flowJson.nodes.find((n: { id: string }) => n.id === "ready")).toMatchObject({
      event: "issue.queue",
      config: { project: "FL0", delegate: "fl0-bot", concurrency: "2" },
    })
  })

  const browserReject = () => ({ ...reject(), screenshots: ["/tmp/review/1-quiet.png"] })
  const scored = (score: number) => () => ({ score, why: "One flag in one file." })
  const reviewers = { score: scored(2), review: approve, "code-review": approve, "browser-review": () => ({ ...approve(), screenshots: [] }) }
  const prComment = (ghCalls: string[][]) => ghCalls.find(c => c[0] === "api" && c[3]?.endsWith("/comments"))

  it("takes a clear ticket to In Progress, builds it until the gates pass, pushes and links the PR, then moves the ticket to In Review", async () => {
    const { plan, issue, ghCalls, visits, commands, scripts, done } = setup({ triage: clear, build: built, ...reviewers }, [1, 0])

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits.build).toBe(2)
    expect(plan.calls.filter(c => c.tool === "update_issue").map(c => c.args.columnId)).toEqual([102, 105])
    expect(plan.issues[0]!.columnId).toBe(105)
    expect(scripts).toEqual(["install", "model", "scope", "publish"])
    expect(commands.at(-1)).toContain(`${issue.identifier} Add a --quiet flag`)
    expect(ghCalls.find(c => c[1] === "create")).toEqual(expect.arrayContaining(["--head", `fl0/${issue.identifier}`, "--repo", "moonthug/fl0"]))
    expect(plan.calls.find(c => c.tool === "add_comment")!.args.body).toBe("Pull request: https://github.com/moonthug/fl0/pull/7")
  })

  it("asks moonthug to review the PR it opens", async () => {
    const { ghCalls, done } = setup({ triage: clear, build: built, ...reviewers })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ghCalls).toContainEqual(["pr", "edit", "7", "--repo", "moonthug/fl0", "--add-reviewer", "moonthug"])
  })

  it("commits as fl0's GitHub App and pushes the run's branch through the github adapter", async () => {
    const { issue, gitCalls, commands, done } = setup({ triage: clear, build: built, ...reviewers })

    expect(await done).toMatchObject({ status: "succeeded" })
    const commit = commands.find(c => c.includes("publish"))!
    expect(commit.slice(-2)).toEqual(["fl0-app[bot]", "1+fl0-app[bot]@users.noreply.github.com"])
    expect(commit[2]).toContain('user.name="$3"')
    expect(commit[2]).not.toContain("git push")
    expect(gitCalls).toEqual([
      ["-C", expect.stringContaining(`fl0-`), "push", "--no-verify", "https://github.com/moonthug/fl0.git", `HEAD:refs/heads/fl0/${issue.identifier}`],
      // Then the remotes, to record the push on the ones for this repo.
      ["-C", expect.stringContaining(`fl0-`), "config", "--get-regexp", "^remote\\..*\\.url$"],
    ])
  })

  it("reviews a change outside apps/web against the ticket and the code, skips the browser, and posts the reviews on the PR", async () => {
    const { visits, ghCalls, done } = setup({ triage: clear, build: built, ...reviewers })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits).toMatchObject({ review: 1, "code-review": 1 })
    expect(visits["browser-review"]).toBeUndefined()
    expect(prComment(ghCalls)!.join(" ")).toContain("**Code and tests:** Matches the ticket.")
  })

  it.each([
    [1, "claude-haiku-5-5"],
    [2, "claude-sonnet-5-5"],
    [3, "claude-opus-5-5"],
    [4, "claude-opus-5-5"],
    [5, "claude-fable-5-2"],
  ])("scores the change once the gates pass, and a score of %i has %s review it", async (score, model) => {
    const { models, done } = setup({ triage: clear, build: built, ...reviewers, score: scored(score) })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(models.score).toEqual(["claude-sonnet-5-5"])
    expect(models.review).toEqual([model])
    expect(models["code-review"]).toEqual([model])
  })

  it("builds on the default model every round, so the score only picks who reviews", async () => {
    const { models, visits, done } = setup({ triage: clear, build: built, ...reviewers, score: scored(5), review: (n: number) => (n === 1 ? reject() : approve()) })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits.score).toBe(2)
    expect(models.build).toEqual(["", ""])
    expect(models.review).toEqual(["claude-fable-5-2", "claude-fable-5-2"])
  })

  it("browser-reviews on the model the score picked", async () => {
    const { models, done } = setup({ triage: clear, build: built, ...reviewers, score: scored(4) }, [0], "apps/web/src/App.tsx\n")

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(models["browser-review"]).toEqual(["claude-opus-5-5"])
  })

  it("states the score, why, and the model in the reviews it posts on the PR", async () => {
    const { ghCalls, done } = setup({ triage: clear, build: built, ...reviewers, score: scored(3) })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(prComment(ghCalls)!.join(" ")).toContain("**Complexity:** 3/5, so reviewed with `claude-opus-5-5`. One flag in one file.")
  })

  it("reworks the same PR from a review on the ticket: triage, build and the ticket review read it, and every review sees the whole branch", async () => {
    const review = { id: 2, body: "**Review of PR #7: changes requested by alex**\nhttps://github.com/moonthug/fl0/pull/7\n\nErrors must still print.", author: "fl0", createdAt: "2026-12-11T12:00:00Z", replyTo: null }
    const pr = { number: 7, title: "TST-1 Add a --quiet flag", url: "https://github.com/moonthug/fl0/pull/7", headRefName: "fl0/TST-1", baseRefName: "main", state: "OPEN", isDraft: false, author: { login: "fl0-app[bot]" } }
    const { prompts, ghCalls, done } = setup({ triage: clear, build: built, ...reviewers }, [0], undefined, [pr], [...DEFAULT_COMMENTS, review])

    expect(await done).toMatchObject({ status: "succeeded" })
    for (const id of ["triage", "build", "review"]) {
      expect(prompts[id]![0]).toContain("Errors must still print.")
      expect(prompts[id]![0]).toMatch(/headed \*\*Review of PR #…\*\*/)
    }
    for (const id of ["score", "review", "code-review"]) expect(prompts[id]![0]).toContain("git diff --cached $(git merge-base HEAD origin/main)")
    expect(ghCalls.some(c => c[0] === "pr" && c[1] === "create")).toBe(false)
    expect(prComment(ghCalls)!.join(" ")).toContain("repos/moonthug/fl0/issues/7/comments")
  })

  it("describes the PR with the last build's summary, which build is told to write in full for the whole change", async () => {
    const build = (n: number) => ({ summary: n === 1 ? "First draft" : "Adds --quiet to fl0 run, tested in cli.test.ts", files: ["apps/server/src/cli.ts"] })
    const { prompts, ghCalls, done } = setup({ triage: clear, build, ...reviewers, review: (n: number) => (n === 1 ? reject() : approve()) })

    expect(await done).toMatchObject({ status: "succeeded" })
    const create = ghCalls.find(c => c[1] === "create")!
    expect(create[create.indexOf("--body") + 1]).toMatch(/^Adds --quiet to fl0 run, tested in cli\.test\.ts/)
    expect(create.join(" ")).not.toContain("First draft")
    for (const prompt of prompts.build!) expect(prompt).toMatch(/in full for the whole change every time/)
  })

  it("hands the browser review's marked screenshots to the builder", async () => {
    const { prompts, done } = setup(
      { triage: clear, build: built, ...reviewers, "browser-review": (n: number) => (n === 1 ? browserReject() : { ...approve(), screenshots: [] }) },
      [0],
      "apps/web/src/App.tsx\n",
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(prompts.build![1]).toContain("/tmp/review/1-quiet.png")
  })

  it("has the browser review keep its steps and screenshots where the agent may write and git ignores", () => {
    const prompt = flowJson.nodes.find((n: { id: string }) => n.id === "browser-review").prompt as string

    expect(prompt).toContain("`.fl0/review/`")
    expect(prompt).not.toContain("mktemp")
    expect(readFileSync(new URL("../../../.gitignore", import.meta.url), "utf8").split("\n")).toContain(".fl0")
  })

  it("reviews a change to apps/web in the browser too", async () => {
    const { visits, ghCalls, done } = setup(
      { triage: clear, build: built, ...reviewers, "browser-review": () => ({ approved: true, findings: [], summary: "Save works.", screenshots: [] }) },
      [0],
      "apps/web/src/App.tsx\n",
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits).toMatchObject({ review: 1, "code-review": 1, "browser-review": 1 })
    expect(prComment(ghCalls)!.join(" ")).toContain("**In the browser:** Save works.")
  })

  it("shows every round's browser screenshots in the reviews comment, uploaded to the month's pre-release and committed to no branch", async () => {
    const { ghCalls, prompts, done } = setup(
      { triage: clear, build: built, ...reviewers, "browser-review": (n: number) => (n === 1 ? browserReject() : { ...approve(), screenshots: [] }) },
      [0],
      "apps/web/src/App.tsx\n",
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    const create = ghCalls.find(c => c[1] === "create")!
    const body = create[create.indexOf("--body") + 1]!
    expect(body).not.toContain("![")
    const comment = prComment(ghCalls)!.join(" ")
    expect(comment).toContain(`**r1-palette.png**\n\n![r1-palette.png](${DOWNLOADS}/pr-fl0-TST-1-`)
    expect(comment).toContain("![r2-palette.png](")
    expect(shots.made).toEqual([expect.objectContaining({ tag_name: expect.stringMatching(/^review-screenshots-\d{4}-\d{2}$/), prerelease: true, make_latest: "false" })])
    expect(ghCalls.filter(c => c[3]?.startsWith(UPLOADS))).toHaveLength(2)
    expect(ghCalls.some(c => c.join(" ").includes("git/"))).toBe(false)
    expect(prompts["browser-review"]![0]).toMatch(/Leave earlier rounds' screenshots in place/)
  })

  it("still opens the PR and posts its reviews when the screenshots can't be uploaded", async () => {
    shots.uploadFails = true
    const { ghCalls, done } = setup({ triage: clear, build: built, ...reviewers }, [0], "apps/web/src/App.tsx\n")

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ghCalls.filter(c => c[3]?.startsWith(UPLOADS))).toHaveLength(3)
    expect(ghCalls.find(c => c[1] === "create")).toBeDefined()
    expect(prComment(ghCalls)!.join(" ")).toContain("The screenshots couldn't be uploaded.")
  })

  it("makes no release and uploads nothing when the browser review took no screenshots", async () => {
    shots.none = true
    const { ghCalls, done } = setup(
      { triage: clear, build: built, ...reviewers, "browser-review": () => ({ approved: true, findings: [], summary: "Save works.", screenshots: [] }) },
      [0],
      "apps/web/src/App.tsx\n",
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ghCalls.some(c => c.join(" ").includes("releases"))).toBe(false)
    expect(prComment(ghCalls)!.join(" ")).toContain("**In the browser:** Save works.")
  })

  it("has no Screenshots section for a change outside apps/web", async () => {
    const { ghCalls, done } = setup({ triage: clear, build: built, ...reviewers })

    expect(await done).toMatchObject({ status: "succeeded" })
    const create = ghCalls.find(c => c[1] === "create")!
    expect(create[create.indexOf("--body") + 1]).not.toContain("Screenshots")
    expect(ghCalls.some(c => c.join(" ").includes("git/"))).toBe(false)
  })

  it.each(["review", "code-review", "browser-review"])("sends a build the %s rejects back to the builder with its findings", async reviewer => {
    const { visits, scripts, prompts, done } = setup(
      { triage: clear, build: built, ...reviewers, [reviewer]: (n: number) => (n === 1 ? browserReject() : { ...approve(), screenshots: [] }) },
      [0],
      "apps/web/src/App.tsx\n",
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits).toMatchObject({ build: 2, [reviewer]: 2 })
    expect(prompts.build![1]).toContain("--quiet still prints node lines")
    expect(scripts.filter(id => id === "publish")).toHaveLength(1)
  })

  it("opens the PR with the unresolved findings, each above its screenshot, when the browser review keeps rejecting", async () => {
    const rejects = (n: number) => ({ approved: false, findings: [`1 The palette covers the title, in r${n}-palette.png`], summary: "Still broken.", screenshots: [] })
    const { visits, ghCalls, done } = setup({ triage: clear, build: built, ...reviewers, "browser-review": rejects }, [0], "apps/web/src/App.tsx\n")

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits).toMatchObject({ build: 3, "browser-review": 3 })
    expect(ghCalls.some(c => c[1] === "create")).toBe(true)
    const comment = prComment(ghCalls)!.join(" ")
    expect(comment).toContain("The pull request was opened with the browser review's findings unresolved")
    expect(comment).toContain(`1 The palette covers the title, in r3-palette.png\n\n![r3-palette.png](${DOWNLOADS}/`)
  })

  it.each([["review", "review-fail"], ["code-review", "code-fail"]])(
    "stops without pushing when the %s keeps rejecting",
    async (reviewer, edge) => {
      const { visits, scripts, ghCalls, done } = setup({ triage: clear, build: built, ...reviewers, [reviewer]: browserReject }, [0], "apps/web/src/App.tsx\n")

      expect(await done).toMatchObject({ status: "stuck", reason: expect.stringContaining(edge) })
      expect(visits).toMatchObject({ build: 3, [reviewer]: 3 })
      expect(scripts).not.toContain("publish")
      expect(ghCalls).toEqual([])
    },
  )

  const unclear = (question = "Quiet for errors too?") => () => ({ clear: false, plan: "", question })
  const asked = (rc: ReturnType<typeof fakeRocketChat>) => rc.messages.filter(m => m.u._id === rc.bot._id && !m.tmid)
  const fl0Comments = (plan: ReturnType<typeof fakePlan>) => plan.calls.filter(c => c.tool === "add_comment").map(c => c.args.body as string)

  // Listens on the waiting run's channels, as fl0 watch does, and hands back the outcome of the first answer.
  async function listening(engine: Engine, runId: string) {
    vi.useFakeTimers()
    let answered: Promise<RunOutcome> | undefined
    const stop = engine.listen(runId, "ask", result => (answered ??= result))
    // Lets the realtime connection open before anyone replies.
    await vi.advanceTimersByTimeAsync(0)
    const outcome = async () => {
      await vi.advanceTimersByTimeAsync(POLL_SEC * 1000)
      stop()
      vi.useRealTimers()

      return answered
    }

    return { outcome }
  }

  it("blocks the ticket, assigns it to Alex, and asks on Rocket.Chat and the ticket when triage finds it unclear, then waits", async () => {
    const { plan, rc, ghCalls, visits, done } = setup({ triage: unclear(), build: built })

    expect(await done).toMatchObject({ status: "waiting" })
    expect(visits.build).toBeUndefined()
    expect(plan.issues[0]).toMatchObject({ columnId: 106, assigneeUserId: "u-person" })
    expect(fl0Comments(plan).at(-1)).toMatch(/TST-1 \(Add a --quiet flag\): Quiet for errors too\?/)
    expect(ghCalls.map(c => c.slice(0, 2).join(" "))).toEqual(["repo view", "pr list"])

    expect(asked(rc)).toHaveLength(1)
    expect(asked(rc)[0]).toMatchObject({ rid: rc.rooms.plain })
    expect(asked(rc)[0]!.msg).toMatch(/TST-1[\s\S]*Quiet for errors too\?[\s\S]*Reply in this thread/)
  })

  it("also asks on the ticket's open PR, saying where to answer, when triage of a rework finds the review unclear", async () => {
    const pr = { number: 7, title: "TST-1 Add a --quiet flag", url: "https://github.com/moonthug/fl0/pull/7", headRefName: "fl0/TST-1", baseRefName: "main", state: "OPEN", isDraft: false, author: { login: "fl0-app[bot]" } }
    const { rc, ghCalls, done } = setup({ triage: unclear("Which errors?"), build: built }, [0], undefined, [pr])

    expect(await done).toMatchObject({ status: "waiting" })
    expect(ghCalls.find(c => c[0] === "pr" && c[1] === "list")).toEqual(expect.arrayContaining(["--head", "fl0/TST-1", "--state", "open"]))
    expect(prComment(ghCalls)).toEqual(expect.arrayContaining([
      "body=**fl0 needs an answer before it can carry on with TST-1:** Which errors?\n\nAnswer in the thread in #fl0 on Rocket.Chat, or in a comment on TST-1.",
    ]))
    expect(prComment(ghCalls)!.join(" ")).toContain("repos/moonthug/fl0/issues/7/comments")
    expect(asked(rc)).toHaveLength(1)
  })

  it("resumes the same run on a reply in the Rocket.Chat thread: back to In Progress, triage again with the answer, then build and open the PR", async () => {
    const { plan, rc, visits, prompts, engine, runId, done } = setup({ triage: n => (n === 1 ? unclear()() : clear()), build: built, ...reviewers })
    expect(await done).toMatchObject({ status: "waiting" })

    const { outcome } = await listening(engine, runId)
    rc.replyInThread("alexId", asked(rc)[0]!._id, "Yes, errors too.")

    expect(await (await outcome())).toMatchObject({ status: "succeeded" })
    expect(visits.triage).toBe(2)
    expect(prompts.triage![1]).toMatch(/the answer: Yes, errors too\. \(from Alex, on rocketchat\)/)
    expect(prompts.build![0]).toContain("Yes, errors too.")
    expect(plan.calls.filter(c => c.tool === "update_issue").map(c => c.args.columnId)).toEqual([102, 106, 102, 105])
    expect(fl0Comments(plan)).toContain("Pull request: https://github.com/moonthug/fl0/pull/7")
  })

  it("resumes the same run on a comment on the ticket, and notes the answer in the Rocket.Chat thread", async () => {
    const { plan, rc, visits, prompts, engine, runId, done } = setup({ triage: n => (n === 1 ? unclear()() : clear()), build: built, ...reviewers })
    expect(await done).toMatchObject({ status: "waiting" })

    const { outcome } = await listening(engine, runId)
    await plan.comment(plan.issues[0]!, "Errors still print.")

    expect(await (await outcome())).toMatchObject({ status: "succeeded" })
    expect(visits.build).toBe(1)
    expect(prompts.triage![1]).toMatch(/the answer: Errors still print\. \(from alex, on itsaplan\)/)
    expect(plan.issues[0]!.columnId).toBe(105)
    await vi.waitFor(() => expect(rc.messages.at(-1)!.msg).toMatch(/Answered on itsaplan by alex: Errors still print\./))
  })

  it("leaves the ticket Blocked with a note when no one answers in 3 days", async () => {
    const { plan, visits, engine, runId, done } = setup({ triage: unclear(), build: built })
    expect(await done).toMatchObject({ status: "waiting" })
    expect(flowJson.nodes.find((n: { id: string }) => n.id === "ask").timeoutMin).toBe(3 * 24 * 60)

    expect(await engine.timeout(runId, "ask")).toMatchObject({ status: "succeeded" })
    expect(visits.triage).toBe(1)
    expect(plan.issues[0]).toMatchObject({ columnId: 106, assigneeUserId: "u-person" })
    expect(fl0Comments(plan).at(-1)).toBe("No answer in 3 days; still Blocked. Move it to Todo once it's clearer.")
  })

  it("counts its rounds of questions with a script that adds 1 to its last output", () => {
    const asked = flowJson.nodes.find((n: { id: string }) => n.id === "asked")
    const round = (last: string) => {
      const [cmd, ...args] = asked.cmd.map((part: string) => renderTemplate(part, { nodes: { asked: { output: { stdout: last } } } }))

      return execFileSync(cmd, args, { encoding: "utf8" })
    }

    expect(round("")).toBe("1\n")
    expect(round("3\n")).toBe("4\n")
  })

  it("stops after 3 rounds of questions, with a note, and leaves the ticket Blocked", async () => {
    const { plan, visits, engine, runId, done } = setup({ triage: n => unclear(`Question ${n}?`)(), build: built })
    expect(await done).toMatchObject({ status: "waiting" })

    for (const n of [1, 2]) expect(await engine.answer(runId, "ask", `Answer ${n}`)).toMatchObject({ status: "waiting" })
    const last = await engine.answer(runId, "ask", "Answer 3")

    expect(last).toEqual({ status: "failed", reason: "fl0 asked 3 questions and the ticket is still unclear" })
    expect(visits.triage).toBe(4)
    expect(visits.build).toBeUndefined()
    expect(fl0Comments(plan).filter(b => b.startsWith("fl0 needs an answer"))).toHaveLength(3)
    expect(fl0Comments(plan).at(-1)).toMatch(/asked 3 questions and still can't build this/)
    expect(plan.issues[0]).toMatchObject({ columnId: 106, assigneeUserId: "u-person" })
  })

  it("shows the ticket's comments to triage and build, and tells triage an answer there settles its question", async () => {
    const { prompts, done } = setup({ triage: clear, build: built, ...reviewers })

    await done
    for (const id of ["triage", "build"]) expect(prompts[id]![0]).toContain("Errors still print under --quiet.")
    expect(prompts.triage![0]).toMatch(/answer, in the comments or above, settles/)
  })

  it("asks in #fl0 only when triage has a question", async () => {
    const { rc, done } = setup({ triage: clear, build: built, ...reviewers })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(rc.messages).toEqual([])
  })
})
