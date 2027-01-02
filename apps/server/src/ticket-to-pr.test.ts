import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type GhResult, type GithubOptions, RocketChatClient, createGithub, createItsaplan, createRocketChat, withoutMarkers } from "@fl0/adapters"
import { fakePlan, fakeRocketChat } from "@fl0/adapters/testing"
import { Engine, type Executor, HumanExecutor, MemoryEventLog, type NodeResult, type RunOutcome, StoreExecutor, SubflowExecutor, type Workspaces, basicExecutors, channelRegistry } from "@fl0/engine"
import { commandOf, Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-ticket-to-pr.json", import.meta.url), "utf8"))
// The child Flows it publishes and reviews through, as they are in flows/.
const children = Object.fromEntries(["build-and-gates", "pr-publish", "pr-review"].map(id => [id, Flow.parse(JSON.parse(readFileSync(new URL(`../../../flows/${id}.json`, import.meta.url), "utf8")))]))
const POLL_SEC = 5
const DEFAULT_COMMENTS = [{ id: 1, body: "Errors still print under --quiet.", author: "alex", createdAt: "2026-12-10T12:00:00Z", replyTo: null }]
const UPLOADS = "https://uploads.github.com/repos/moonthug/fl0/releases/3/assets"
const DOWNLOADS = "https://github.com/moonthug/fl0/releases/download/review-screenshots-2026-12"
// Set by a test whose screenshot uploads fail every try.
const shots = { uploadFails: false, none: false, made: [] as unknown[] }
const ok = (value: unknown): GhResult => ({ exitCode: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" })

// What a stand-in agent returns to fail its attempt, as the real one does when its API call drops.
class Dropped extends Error {
  override cause = "agent:error_during_execution"
}

type Posted = { name: string; body: string; commit: string; comments: { path: string; line: number; body: string }[] }

// The code review and ChatGPT's run side by side, so either may post first: the history with the code review's put first.
function codeReviewFirst(history: string[]): string[] {
  const ordered = [...history]
  for (let i = 1; i < ordered.length; i++) {
    const [before, after] = [ordered[i - 1]!, ordered[i]!]
    if (before.endsWith(": Second opinion (ChatGPT)") && after.endsWith(": Code and tests")) ordered.splice(i - 1, 2, after, before)
  }

  return ordered
}

// The ticket's pull request as GitHub would hold it, so a test can read what a person sees and in what order it happened.
type Earlier = { reviews: Posted[]; comments: PrComment[] }
type PrComment = { id: number; body: string; in_reply_to_id?: number; pull_request_review_id?: number; path?: string; line?: number }

function fakePull(open: unknown[], earlier: Earlier = { reviews: [], comments: [] }) {
  const pull = {
    prs: [...open] as Record<string, unknown>[],
    history: [] as string[],
    reviews: [...earlier.reviews],
    comments: [...earlier.comments],
    conversation: [] as string[],
    body: "",
    pushes: 0,
    sha: () => String(pull.pushes).repeat(40),
    replies: () => pull.comments.filter(c => c.in_reply_to_id).map(c => [c.in_reply_to_id, c.body]),
  }
  const field = (args: string[], name: string) => args.find(a => a.startsWith(`${name}=`))?.slice(name.length + 1)
  const setDraft = (isDraft: boolean) => {
    pull.prs[0]!.isDraft = isDraft
    pull.history.push(isDraft ? "draft" : "ready")
  }
  // cli.ts and App.tsx show lines 1 to 3.
  const files = ["apps/server/src/cli.ts", "apps/web/src/App.tsx"].map(filename => ({ filename, patch: "@@ -1,2 +1,3 @@\n a\n+b\n c" }))

  const answer = (args: string[]): GhResult | undefined => {
    const line = args.join(" ").replace("--paginate --slurp ", "").replace("?per_page=100", "")
    const api = "repos/moonthug/fl0"
    if (line.startsWith("pr list")) return ok(pull.prs)
    if (line.startsWith(`api ${api}/compare/`)) return ok({ ahead_by: 1 })
    if (line.startsWith("pr create")) {
      pull.prs = [{ number: 7, title: "", url: "https://github.com/moonthug/fl0/pull/7", headRefName: "", baseRefName: args[args.indexOf("--base") + 1], state: "OPEN", isDraft: args.includes("--draft"), author: null }]
      pull.body = args[args.indexOf("--body") + 1]!
      pull.history.push(args.includes("--draft") ? "open draft" : "open")

      return ok("https://github.com/moonthug/fl0/pull/7\n")
    }
    if (line.startsWith("pr ready 7")) return setDraft(args.includes("--undo")), ok("")
    if (line.startsWith("pr edit 7")) return pull.history.push("ask moonthug"), ok("https://github.com/moonthug/fl0/pull/7\n")
    if (line.startsWith(`api --method PATCH ${api}/pulls/7`)) return (pull.body = field(args, "body")!), ok({})
    if (line === `api ${api}/pulls/7`) {
      const { url, headRefName, baseRefName, isDraft } = pull.prs[0]! as Record<string, string>

      return ok({ number: 7, title: "", html_url: url, state: "open", merged: false, draft: isDraft, mergeable: true, user: { login: "fl0-app[bot]" }, head: { ref: headRefName, sha: pull.sha() }, base: { ref: baseRefName } })
    }
    if (line === `api ${api}/pulls/7/files`) return ok([files])
    if (line.startsWith(`api --method POST ${api}/pulls/7/reviews`)) {
      const sent = JSON.parse(readFileSync(args[args.indexOf("--input") + 1]!, "utf8"))
      const name = /· (.+)/.exec(sent.body)![1]!
      pull.reviews.push({ name, body: sent.body, commit: sent.commit_id, comments: sent.comments })
      for (const c of sent.comments) pull.comments.push({ id: 900 + pull.comments.length, body: c.body, pull_request_review_id: pull.reviews.length, path: c.path, line: c.line })
      pull.history.push(`${/^\*\*(.+?)\*\*/.exec(sent.body)![1]}: ${name}`)

      return ok({ id: pull.reviews.length, html_url: `https://github.com/moonthug/fl0/pull/7#pullrequestreview-${pull.reviews.length}` })
    }
    // The comments of the review asked for: two reviews of one round post side by side, so the latest may be another's.
    const ofReview = /pulls\/7\/reviews\/(\d+)\/comments$/.exec(line)
    if (ofReview) {
      const id = Number(ofReview[1])
      const before = pull.reviews.slice(0, id - 1).reduce((n, r) => n + r.comments.length, 0)

      return ok([pull.comments.filter(c => c.in_reply_to_id === undefined).slice(before, before + pull.reviews[id - 1]!.comments.length)])
    }
    if (line === `api ${api}/pulls/7/reviews`) {
      const at = (i: number) => `2026-12-20T10:${String(i).padStart(2, "0")}:00Z`

      return ok([pull.reviews.map((r, i) => ({ id: i + 1, html_url: `https://github.com/moonthug/fl0/pull/7#pullrequestreview-${i + 1}`, body: r.body, state: "COMMENTED", submitted_at: at(i), user: { login: "fl0-app[bot]" } }))])
    }
    if (line === `api ${api}/pulls/7/comments`) return ok([pull.comments])
    const thread = /POST repos\/moonthug\/fl0\/pulls\/7\/comments\/(\d+)\/replies/.exec(line)
    if (thread) {
      pull.comments.push({ id: 900 + pull.comments.length, body: field(args, "body")!, in_reply_to_id: Number(thread[1]) })
      pull.history.push("reply")

      return ok({ id: 1 })
    }
    if (line === `api ${api}/issues/7/comments`) return ok([pull.conversation.map(body => ({ body }))])
    if (line.startsWith(`api --method POST ${api}/issues/7/comments`)) {
      pull.conversation.push(field(args, "body")!)

      return ok({ id: 1, html_url: "https://github.com/moonthug/fl0/pull/7#issuecomment-1" })
    }

    return undefined
  }

  return { pull, answer }
}

// The real Flow and store nodes; agents, scripts and gates are stand-ins that answer by node id.
function setup(agents: Record<string, (visit: number) => unknown>, gateExits: number[] = [0], changed = "apps/server/src/cli.ts\n", openPrs: unknown[] = [], comments = DEFAULT_COMMENTS, earlier?: Earlier, stacksOn?: { key: string; pr: number; branch: string }) {
  const plan = fakePlan()
  const issue = plan.add({ title: "Add a --quiet flag", description: "fl0 run prints every event; --quiet prints only the outcome." })
  const ghCalls: string[][] = []
  // fl0's GitHub App, without a key or the network: it commits and pushes, and push hands git its token.
  const app = { token: async () => "ghs_test", identity: async () => ({ name: "fl0-app[bot]", email: "1+fl0-app[bot]@users.noreply.github.com" }) }
  const gitCalls: string[][] = []
  const { pull, answer } = fakePull(openPrs, earlier)
  const release = { id: 3, upload_url: `${UPLOADS}{?name,label}`, assets: [] as { name: string; browser_download_url: string }[] }
  const github = createGithub({
    repo: "moonthug/fl0",
    // Upload tries wait between them; the test needn't.
    sleep: async () => {},
    app: app as unknown as NonNullable<GithubOptions["app"]>,
    git: async args => {
      gitCalls.push(args)
      if (args.includes("push")) pull.pushes++

      return { exitCode: 0, stdout: args.includes("rev-parse") ? pull.sha() : "", stderr: "" }
    },
    gh: async args => {
      ghCalls.push(args)
      const line = args.join(" ")
      // The second opinion is posted beside the code review; holding it a moment keeps the order of their reviews fixed.
      if (line.startsWith("api --method POST repos/moonthug/fl0/pulls/7/reviews") && readFileSync(args[args.indexOf("--input") + 1]!, "utf8").includes("· Second opinion (ChatGPT)")) {
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      if (line.startsWith("repo view")) return ok({ nameWithOwner: "moonthug/fl0", defaultBranchRef: { name: "main" } })
      const answered = answer(args)
      if (answered) return answered
      // The month's screenshots pre-release: new on the first publish, then uploaded to.
      if (line.startsWith("api repos/moonthug/fl0/releases/tags/review-screenshots-")) return shots.made.length ? ok(release) : { exitCode: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }
      if (line.startsWith("api --method POST repos/moonthug/fl0/releases")) {
        shots.made.push(JSON.parse(readFileSync(args[args.indexOf("--input") + 1]!, "utf8")))

        return ok(release)
      }
      if (line.startsWith(`api --method POST ${UPLOADS}`)) {
        if (shots.uploadFails) return { exitCode: 1, stdout: "", stderr: "gh: Server Error (HTTP 502)" }
        const name = new URL(args[3]!).searchParams.get("name")!

        const asset = { name, browser_download_url: `${DOWNLOADS}/${name}` }
        release.assets.push(asset)

        return ok(asset)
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
  const sessions: Record<string, (string | undefined)[]> = {}
  const runs: Record<string, string[]> = {}
  const visit = (id: string) => (visits[id] = (visits[id] ?? 0) + 1)
  const agent: Executor<"agent"> = {
    run: async (node, ctx): Promise<NodeResult> => {
      ;(prompts[node.id] ??= []).push(renderTemplate(node.prompt, ctx.data))
      ;(models[node.id] ??= []).push(renderTemplate(node.model ?? "", ctx.data))
      ;(sessions[node.id] ??= []).push(ctx.resumeSession ?? ctx.session)
      ;(runs[node.id] ??= []).push(ctx.runId)
      // The browser review saves a screenshot per round, as the real one does in .fl0/review/.
      if (node.id === "browser-review" && !shots.none) {
        mkdirSync(join(ctx.workspace, ".fl0/review"), { recursive: true })
        writeFileSync(join(ctx.workspace, `.fl0/review/r${(visits[node.id] ?? 0) + 1}-palette.png`), "png")
      }

      const output = agents[node.id]!(visit(node.id))
      if (output instanceof Dropped) return { kind: "failed", reason: output.message, cause: output.cause, sessionId: ctx.runId }

      return { kind: "finished", output, sessionId: ctx.runId }
    },
  }
  const script: Executor<"script"> = {
    run: async (node, ctx) => {
      commands.push(commandOf(node).map(part => renderTemplate(part, ctx.data)))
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
    run: async node => {
      // Whether the build changed anything isn't one of the build's gates, so a test sets its exit by name.
      if (node.id === "changed") return { kind: "finished", output: { exitCode: Number(agents.changed?.(visit(node.id)) ?? 0), stdout: "", durationMs: 1 } }

      return { kind: "finished", output: { exitCode: gateExits[visit(node.id) - 1] ?? 0, stdout: "1 test failed", durationMs: 1 } }
    },
  }
  const workspaces: Workspaces = {
    open: async ({ runId }) => ({ type: "worktree", path: mkdtempSync(join(tmpdir(), `fl0-${runId}-`)), branch: `fl0/${issue.identifier}`, base: "abc123", baseRef: "origin/main", baseCommit: "abc" }),
    close: async () => ({ removed: true }),
  }

  const log = new MemoryEventLog()
  const subflow = new SubflowExecutor({ flows: id => children[id], engine: () => engine, log })
  const engine: Engine = new Engine({ log, workspaces, channels, sleep: async () => {}, executors: { ...basicExecutors, agent, script, gate, store: new StoreExecutor(adapters), human: new HumanExecutor(channels), subflow } })
  const flow = Flow.parse(flowJson)
  const trigger = { issue: { key: issue.identifier, title: issue.title, description: issue.description, comments }, ...(stacksOn && { stacksOn }) }
  const runId = engine.start(flow, trigger)

  return { plan, rc, issue, pull, gitCalls, ghCalls, visits, commands, scripts, prompts, models, sessions, runs, adapters, engine, runId, done: engine.run(runId) }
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
  const built = () => ({ summary: "Add --quiet to fl0 run", files: ["apps/server/src/cli.ts"], fixed: [] })
  const approve = () => ({ approved: true, findings: [], summary: "Matches the ticket." })
  const reject = () => ({ approved: false, findings: [{ file: "apps/server/src/cli.ts", line: 2, body: "--quiet still prints node lines" }], summary: "Not yet." })

  it("validates against the real adapters", () => {
    const { adapters } = setup({})

    expect(validateFlow(flowJson, { adapters })).toMatchObject({ ok: true })
  })

  // One at a time: parallel Runs on one repo kept conflicting with each other.
  it("works the Todo queue for fl0-bot one ticket at a time, instead of waiting for a ticket to be moved", () => {
    expect(flowJson.nodes.find((n: { id: string }) => n.id === "ready")).toMatchObject({
      event: "issue.queue",
      config: { project: "FL0", delegate: "fl0-bot", concurrency: "1" },
    })
    expect(flowJson.policy.maxRuns).toBe(1)
  })

  const browserReject = () => ({ ...reject(), screenshots: ["/tmp/review/1-quiet.png"] })
  const scored = (score: number) => () => ({ score, why: "One flag in one file." })
  const reviewers = { score: scored(2), review: approve, "code-review": approve, "gpt-review": approve, "browser-review": () => ({ ...approve(), screenshots: [] }) }
  const prComment = (ghCalls: string[][]) => ghCalls.find(c => c[0] === "api" && c[3]?.endsWith("/comments"))?.map(withoutMarkers)

  it("takes a clear ticket to In Progress, builds it until the gates pass, pushes and links the PR, then moves the ticket to In Review", async () => {
    const { plan, issue, ghCalls, visits, commands, scripts, done } = setup({ triage: clear, build: built, ...reviewers }, [1, 0])

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits.build).toBe(2)
    expect(plan.calls.filter(c => c.tool === "update_issue").map(c => c.args.columnId)).toEqual([102, 105])
    expect(plan.issues[0]!.columnId).toBe(105)
    expect(scripts).toEqual(["install", "publish", "fetch-base", "model", "scope"])
    // The commit's subject is the ticket's key and title, each its own argument to the script.
    expect(commands[scripts.indexOf("publish")]).toEqual(expect.arrayContaining([issue.identifier, "Add a --quiet flag"]))
    expect(ghCalls.find(c => c[1] === "create")).toEqual(expect.arrayContaining(["--head", `fl0/${issue.identifier}`, "--repo", "moonthug/fl0"]))
    expect(withoutMarkers(plan.calls.find(c => c.tool === "add_comment")!.args.body as string)).toBe("Pull request: https://github.com/moonthug/fl0/pull/7")
  })

  it.each([
    ["its blocker's branch when it stacks on one", { key: "TST-9", pr: 3, branch: "fl0/tst-9" }, "fl0/tst-9"],
    ["main when it doesn't", undefined, "main"],
  ])("opens the ticket's PR against %s, and keeps to that PR when a review sends it back", async (_, stacksOn, base) => {
    const review = (visit: number) => (visit === 1 ? reject() : approve())
    const { ghCalls, prompts, done } = setup({ triage: clear, build: built, ...reviewers, "code-review": review }, undefined, undefined, undefined, undefined, undefined, stacksOn)

    expect(await done).toMatchObject({ status: "succeeded" })
    const opened = ghCalls.filter(c => c[1] === "create")
    expect(opened.map(c => c[c.indexOf("--base") + 1])).toEqual([base])
    expect(prompts["code-review"]![1]).toContain(`git merge-base HEAD origin/${base})`)
  })

  it("asks moonthug to review the PR it opens", async () => {
    const { ghCalls, done } = setup({ triage: clear, build: built, ...reviewers })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ghCalls).toContainEqual(["pr", "edit", "7", "--repo", "moonthug/fl0", "--add-reviewer", "moonthug"])
  })

  it("commits as fl0's GitHub App and pushes the run's branch through the github adapter", async () => {
    const { issue, gitCalls, commands, scripts, done } = setup({ triage: clear, build: built, ...reviewers })

    expect(await done).toMatchObject({ status: "succeeded" })
    const commit = commands[scripts.indexOf("publish")]!
    expect(commit.slice(4, 6)).toEqual(["fl0-app[bot]", "1+fl0-app[bot]@users.noreply.github.com"])
    expect(commit[2]).toContain('user.name="$1"')
    expect(commit[2]).not.toContain("git push")
    expect(gitCalls).toEqual([
      // First the remotes naming this repo: what they hold is already on GitHub, and the push is recorded on them.
      ["-C", expect.stringContaining(`fl0-`), "config", "--get-regexp", "^remote\\..*\\.url$"],
      // Then what the push would publish, so a commit that isn't the App's or a screenshot stops it.
      ["-C", expect.stringContaining(`fl0-`), "log", expect.stringContaining("%an"), "--name-status", "--no-renames", "-c", "HEAD", "--not"],
      // And what the branch holds on GitHub, so a rewritten one is refused in plain words.
      ["-C", expect.stringContaining(`fl0-`), "ls-remote", "https://github.com/moonthug/fl0.git", `refs/heads/fl0/${issue.identifier}`],
      ["-C", expect.stringContaining(`fl0-`), "push", "--no-verify", "https://github.com/moonthug/fl0.git", `HEAD:refs/heads/fl0/${issue.identifier}`],
      // Then the commit it pushed, which the reviews are posted on.
      ["-C", expect.stringContaining(`fl0-`), "rev-parse", "HEAD"],
    ])
  })

  it("opens a draft before its first review, posts each review on its commit, then marks it ready and asks a person", async () => {
    const { pull, visits, done } = setup({ triage: clear, build: built, ...reviewers })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(codeReviewFirst(pull.history).slice(0, 5)).toEqual(["open draft", "Approved: Against the ticket", "Approved: Code and tests", "Approved: Second opinion (ChatGPT)", "ready"])
    expect(pull.history).toHaveLength(6)
    expect(pull.history).toContain("ask moonthug")
    expect(pull.reviews.map(r => r.commit)).toEqual([pull.sha(), pull.sha(), pull.sha()])
    expect(pull.reviews[1]!.body).toContain("Matches the ticket.")
    expect(pull.conversation).toEqual([])
    expect(visits["browser-review"]).toBeUndefined()
  })

  it("shows a rejected round's findings, its fix as a new commit and a reply to each fixed one on the same PR", async () => {
    const findings = [
      { file: "apps/server/src/cli.ts", line: 2, body: "Node lines still print" },
      { file: "apps/server/src/cli.ts", line: 90, body: "This caller breaks" },
      { file: "apps/server/src/cli.ts", line: 3, body: "Not fixed this time" },
    ]
    const codeReview = () => pull.reviews.findIndex(r => r.name === "Code and tests")
    const build = (n: number) => ({ ...built(), fixed: n === 1 ? [] : ["c900", `r${codeReview() + 1}-1`] })
    const { pull, prompts, ghCalls, visits, done } = setup({ triage: clear, build, ...reviewers, "code-review": (n: number) => (n === 1 ? { approved: false, findings, summary: "Not yet." } : approve()) })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(codeReviewFirst(pull.history).slice(0, 10)).toEqual([
      "open draft", "Approved: Against the ticket", "Changes needed: Code and tests", "Approved: Second opinion (ChatGPT)",
      "reply", "Approved: Against the ticket", "Approved: Code and tests", "Approved: Second opinion (ChatGPT)", "ready", expect.anything(),
    ])
    const rejected = pull.reviews[codeReview()]!
    expect(rejected.comments.map(c => [c.path, c.line])).toEqual([["apps/server/src/cli.ts", 2], ["apps/server/src/cli.ts", 3]])
    expect(rejected.body).toContain("**1.** `apps/server/src/cli.ts` line 90: This caller breaks")
    expect(pull.pushes).toBe(2)
    expect(rejected.commit).toBe("1".repeat(40))
    expect(pull.reviews.at(-1)!.commit).toBe("2".repeat(40))
    expect(pull.replies()).toEqual([[900, `Fixed in ${"2".repeat(40)}.`]])
    expect(pull.conversation).toEqual([expect.stringContaining(`Fixed in ${"2".repeat(40)}:\n\n- finding 1 of`)])
    for (const id of ["c900", `r${codeReview() + 1}-1`, "c901"]) expect(prompts.build![1]).toContain(`"id":"${id}"`)
    expect(ghCalls.filter(c => c[1] === "create")).toHaveLength(1)
    expect(visits).toMatchObject({ build: 2, gates: 2 })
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

  it("posts the ChatGPT second opinion but doesn't wait on it: a PR it rejects still goes ready on the code review's approval", async () => {
    const { pull, visits, prompts, done } = setup({ triage: clear, build: built, ...reviewers, "gpt-review": reject })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits).toMatchObject({ build: 1, "gpt-review": 1 })
    expect(codeReviewFirst(pull.history).slice(0, 5)).toEqual(["open draft", "Approved: Against the ticket", "Approved: Code and tests", "Changes needed: Second opinion (ChatGPT)", "ready"])
    expect(prompts.build![0]).toContain("Second opinion (ChatGPT), advisory")
  })

  it("names the model, the score and why in each review", async () => {
    const { pull, done } = setup({ triage: clear, build: built, ...reviewers, score: scored(3) })

    expect(await done).toMatchObject({ status: "succeeded" })
    // The second opinion runs on its own model, whatever the score.
    for (const { name, body } of pull.reviews) {
      const model = name === "Second opinion (ChatGPT)" ? "gpt-6.2-sol" : "claude-opus-5-5"
      expect(body).toContain(`Reviewed by \`${model}\`, complexity 3/5: One flag in one file.`)
    }
  })

  it("reworks the same PR from the findings its earlier reviews left open: triage and build read them, and a fixed one gets its reply", async () => {
    const pr = { number: 7, title: "TST-1 Add a --quiet flag", url: "https://github.com/moonthug/fl0/pull/7", headRefName: "fl0/TST-1", baseRefName: "main", state: "OPEN", isDraft: true, author: { login: "fl0-app[bot]" } }
    const earlier: Earlier = {
      reviews: [{ name: "Code and tests", body: "**Changes needed** · Code and tests\n\nNot yet.", commit: "0".repeat(40), comments: [{ path: "apps/server/src/cli.ts", line: 2, body: "Errors must still print." }] }],
      comments: [{ id: 900, body: "Errors must still print.\n\n<!-- fl0:finding 0 -->", pull_request_review_id: 1, path: "apps/server/src/cli.ts", line: 2 }],
    }
    const build = () => ({ ...built(), fixed: ["c900"] })
    const { prompts, pull, done } = setup({ triage: clear, build, ...reviewers }, [0], undefined, [pr], DEFAULT_COMMENTS, earlier)

    expect(await done).toMatchObject({ status: "succeeded" })
    for (const id of ["triage", "build"]) expect(prompts[id]![0]).toContain("- c900: `apps/server/src/cli.ts` line 2: Errors must still print.")
    expect(pull.replies()).toContainEqual([900, `Fixed in ${pull.sha()}.`])
  })

  it("reworks the same PR from a review on the ticket: triage, build and the ticket review read it, and every review sees the whole branch", async () => {
    const review = { id: 2, body: "**Review of PR #7: changes requested by alex**\nhttps://github.com/moonthug/fl0/pull/7\n\nErrors must still print.", author: "fl0", createdAt: "2026-12-11T12:00:00Z", replyTo: null }
    const pr = { number: 7, title: "TST-1 Add a --quiet flag", url: "https://github.com/moonthug/fl0/pull/7", headRefName: "fl0/TST-1", baseRefName: "main", state: "OPEN", isDraft: false, author: { login: "fl0-app[bot]" } }
    const { prompts, pull, ghCalls, done } = setup({ triage: clear, build: built, ...reviewers }, [0], undefined, [pr], [...DEFAULT_COMMENTS, review])

    expect(await done).toMatchObject({ status: "succeeded" })
    for (const id of ["triage", "build", "review"]) {
      expect(prompts[id]![0]).toContain("Errors must still print.")
      expect(prompts[id]![0]).toMatch(/headed \*\*Review of PR #…\*\*/)
    }
    for (const id of ["score", "review", "code-review"]) expect(prompts[id]![0]).toContain("git diff --cached $(git merge-base HEAD origin/main)")
    expect(ghCalls.some(c => c[0] === "pr" && c[1] === "create")).toBe(false)
    expect(codeReviewFirst(pull.history).slice(0, 5)).toEqual(["draft", "Approved: Against the ticket", "Approved: Code and tests", "Approved: Second opinion (ChatGPT)", "ready"])
    expect(pull.history).toContain("ask moonthug")
    expect(pull.body).toMatch(/^Add --quiet to fl0 run/)
  })

  it("describes the PR with the last build's summary, which build is told to write in full for the whole change", async () => {
    const build = (n: number) => ({ summary: n === 1 ? "First draft" : "Adds --quiet to fl0 run, tested in cli.test.ts", files: ["apps/server/src/cli.ts"], fixed: [] })
    const { prompts, pull, done } = setup({ triage: clear, build, ...reviewers, review: (n: number) => (n === 1 ? reject() : approve()) })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(pull.body).toMatch(/^Adds --quiet to fl0 run, tested in cli\.test\.ts/)
    expect(pull.body).not.toContain("First draft")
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
    const node = children["pr-review"]!.nodes.find(n => n.id === "browser-review")!
    const prompt = node.type === "agent" ? node.prompt : ""

    expect(prompt).toContain("`.fl0/review/`")
    expect(prompt).not.toContain("mktemp")
    expect(readFileSync(new URL("../../../.gitignore", import.meta.url), "utf8").split("\n")).toContain(".fl0")
  })

  it("reviews a change to apps/web in the browser too, before the PR is ready", async () => {
    const { visits, pull, done } = setup({ triage: clear, build: built, ...reviewers }, [0], "apps/web/src/App.tsx\n")

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits).toMatchObject({ review: 1, "code-review": 1, "browser-review": 1 })
    expect(pull.history.slice(4, 6)).toEqual(["Approved: In the browser", "ready"])
  })

  it("shows each browser round's own screenshots in its review, uploaded to the month's pre-release and committed to no branch", async () => {
    const rejects = { approved: false, findings: [{ body: "1 The palette covers the title, in r1-palette.png" }], summary: "Broken.", screenshots: [] }
    const { pull, ghCalls, prompts, done } = setup(
      { triage: clear, build: built, ...reviewers, "browser-review": (n: number) => (n === 1 ? rejects : { ...approve(), screenshots: [] }) },
      [0],
      "apps/web/src/App.tsx\n",
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    const [first, second] = pull.reviews.filter(r => r.name === "In the browser")
    expect(first!.body).toContain(`1 The palette covers the title, in r1-palette.png\n\n![r1-palette.png](${DOWNLOADS}/pr-fl0-TST-1-`)
    expect(second!.body).toContain("![r2-palette.png](")
    expect(second!.body).not.toContain("![r1-palette.png](")
    expect(pull.body).not.toContain("![")
    expect(shots.made).toEqual([expect.objectContaining({ tag_name: expect.stringMatching(/^review-screenshots-\d{4}-\d{2}$/), prerelease: true, make_latest: "false" })])
    expect(ghCalls.filter(c => c[3]?.startsWith(UPLOADS))).toHaveLength(2)
    expect(ghCalls.some(c => c.join(" ").includes("git/"))).toBe(false)
    expect(prompts["browser-review"]![0]).toMatch(/Leave earlier rounds' screenshots in place/)
  })

  it("still posts the browser review when the screenshots can't be uploaded", async () => {
    shots.uploadFails = true
    const { pull, ghCalls, done } = setup({ triage: clear, build: built, ...reviewers }, [0], "apps/web/src/App.tsx\n")

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ghCalls.filter(c => c[3]?.startsWith(UPLOADS))).toHaveLength(3)
    expect(pull.reviews.at(-1)!.body).toContain("The screenshots couldn't be uploaded.")
  })

  it("makes no release and uploads nothing when the browser review took no screenshots", async () => {
    shots.none = true
    const { pull, ghCalls, done } = setup(
      { triage: clear, build: built, ...reviewers, "browser-review": () => ({ approved: true, findings: [], summary: "Save works.", screenshots: [] }) },
      [0],
      "apps/web/src/App.tsx\n",
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(ghCalls.some(c => c.join(" ").includes("releases"))).toBe(false)
    expect(pull.reviews.at(-1)!.body).toContain("Save works.")
  })

  it.each(["review", "code-review", "browser-review"])("sends a build the %s rejects back to the builder with its findings", async reviewer => {
    const { visits, pull, prompts, done } = setup(
      { triage: clear, build: built, ...reviewers, [reviewer]: (n: number) => (n === 1 ? browserReject() : { ...approve(), screenshots: [] }) },
      [0],
      "apps/web/src/App.tsx\n",
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits).toMatchObject({ build: 2, [reviewer]: 2 })
    expect(prompts.build![1]).toContain("--quiet still prints node lines")
    expect(pull.pushes).toBe(2)
  })

  it.each([["review", "Against the ticket"], ["code-review", "Code and tests"], ["browser-review", "In the browser"]])(
    "leaves the PR a draft with its open findings, and says so on it and the ticket, when the %s keeps rejecting",
    async (reviewer, name) => {
      const { plan, pull, visits, done } = setup({ triage: clear, build: built, ...reviewers, [reviewer]: browserReject }, [0], "apps/web/src/App.tsx\n")

      expect(await done).toEqual({ status: "failed", reason: `out of tries: the review "${name}" still asks for changes` })
      expect(visits).toMatchObject({ build: 3, [reviewer]: 3 })
      expect(pull.prs[0]).toMatchObject({ isDraft: true })
      expect(pull.history).not.toContain("ready")
      expect(pull.history).not.toContain("ask moonthug")
      expect(pull.reviews.filter(r => r.name === name)).toHaveLength(3)
      expect(pull.conversation).toEqual([expect.stringContaining(`this stays a draft.** out of tries: the review "${name}" still asks for changes.`)])
      const note = fl0Comments(plan).at(-1)!
      expect(note).toContain("https://github.com/moonthug/fl0/pull/7")
      expect(note).toContain("- c902: `apps/server/src/cli.ts` line 2: --quiet still prints node lines")
      expect(plan.issues[0]).toMatchObject({ columnId: 106, assigneeUserId: "u-person" })
    },
  )

  it("has build carry on its session when a review sends the PR back, though each round builds in a new build-and-gates child Run", async () => {
    const rejectOnce = (visit: number) => (visit === 1 ? reject() : approve())
    const { sessions, runs, runId, done } = setup({ triage: clear, build: built, ...reviewers, review: rejectOnce })

    expect(await done).toMatchObject({ status: "succeeded" })
    // The stub names each session after the Run it was made in, so the second round resumes the first child Run's.
    const [firstRun, secondRun] = runs.build!
    expect([firstRun, secondRun]).not.toContain(runId)
    expect(secondRun).not.toBe(firstRun)
    expect(sessions.build).toEqual([undefined, firstRun])
  })

  it("says the PR stays a draft when a fix's checks keep failing too", async () => {
    const { plan, pull, done } = setup({ triage: clear, build: built, ...reviewers, review: reject }, [0, 1, 1, 1, 1])

    // The gates run in the build-and-gates child, so the build Node fails with the child stuck on their limit.
    expect(await done).toMatchObject({ status: "failed", reason: expect.stringContaining("gates-fail reached its limit of 3") })
    expect(pull.pushes).toBe(1)
    expect(pull.prs[0]).toMatchObject({ isDraft: true })
    expect(pull.conversation).toEqual([expect.stringContaining("gates-fail reached its limit of 3")])
    expect(fl0Comments(plan).at(-1)).toContain("--quiet still prints node lines")
  })

  it("opens no PR and says nothing on GitHub when the checks never pass", async () => {
    const { ghCalls, done } = setup({ triage: clear, build: built, ...reviewers }, [1, 1, 1, 1])

    expect(await done).toMatchObject({ status: "failed", reason: expect.stringContaining("gates-fail reached its limit of 3") })
    // Only the look for its open PR's findings; nothing is written.
    expect(ghCalls.map(c => c.slice(0, 2).join(" "))).toEqual(["repo view", "pr list"])
  })

  it("says on the ticket why it stopped and blocks it, pushing nothing, when the build fails before there is a PR", async () => {
    const { plan, pull, done } = setup({ triage: clear, build: built, ...reviewers }, [1, 1, 1, 1])

    expect(await done).toMatchObject({ status: "failed", reason: expect.stringContaining("gates-fail reached its limit of 3") })
    expect(pull.pushes).toBe(0)
    expect(fl0Comments(plan)).toEqual([expect.stringMatching(/^fl0 has stopped: [\s\S]*gates-fail reached its limit of 3[\s\S]*move TST-1 back to Todo/)])
    expect(plan.issues[0]).toMatchObject({ columnId: 106, assigneeUserId: "u-person" })
  })

  it("says so on the ticket when triage fails too", async () => {
    const { plan, visits, done } = setup({ triage: () => new Dropped("API Error: 529 overloaded") })

    expect(await done).toMatchObject({ status: "failed", reason: expect.stringContaining("529 overloaded") })
    expect(visits.build).toBeUndefined()
    expect(fl0Comments(plan)).toEqual([expect.stringContaining("529 overloaded")])
    expect(plan.issues[0]).toMatchObject({ columnId: 106, assigneeUserId: "u-person" })
  })

  it("pushes nothing and puts the build's summary on the ticket, blocked, when the build changed nothing", async () => {
    const summary = "No code was changed in this run.\n\nThe ticket needs `flows/x.json`, which is protected."
    const { plan, pull, scripts, ghCalls, done } = setup({ triage: clear, build: () => ({ summary, files: [], fixed: [] }), changed: () => 1, ...reviewers })

    expect(await done).toMatchObject({ status: "failed", reason: "the build changed nothing: No code was changed in this run" })
    expect(scripts).toEqual(["install"])
    expect(pull.pushes).toBe(0)
    expect(ghCalls.some(c => c[1] === "create")).toBe(false)
    expect(fl0Comments(plan)).toEqual([`fl0 has stopped: the build changed nothing: No code was changed in this run.\n\nWhat the build said:\n\n${summary}\n\nTo have fl0 try again, move TST-1 back to Todo.`])
    expect(plan.issues[0]).toMatchObject({ columnId: 106, assigneeUserId: "u-person" })
  })

  describe("whether the build changed anything", () => {
    // The Flow's real script, in a clone of a real repo whose blocker's branch is one commit ahead of main.
    const passes = (change: (git: (...args: string[]) => void, dir: string) => void, branch = "") => {
      const [origin, dir] = [mkdtempSync(join(tmpdir(), "fl0-origin-")), mkdtempSync(join(tmpdir(), "fl0-clone-"))]
      const gitIn = (cwd: string) => (...args: string[]) => void execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" })
      const at = gitIn(origin)
      at("init", "-q", "-b", "main")
      at("commit", "-q", "--allow-empty", "-m", "first")
      at("checkout", "-q", "-b", "fl0/blocker")
      at("commit", "-q", "--allow-empty", "-m", "blocker")
      const git = gitIn(dir)
      git("clone", "-q", origin, ".")
      git("checkout", "-q", "-b", "work", branch ? `origin/${branch}` : "origin/main")
      change(git, dir)

      const [file, ...args] = commandOf(flowJson.nodes.find((n: { id: string }) => n.id === "changed")).map(part => renderTemplate(part, { trigger: { ...(branch && { stacksOn: { branch } }) } }))
      try {
        execFileSync(file!, args, { cwd: dir, stdio: "pipe" })

        return true
      } catch {
        return false
      }
    }

    it.each([
      ["fails on a branch equal to main", false, () => {}, ""],
      ["fails on a branch equal to its blocker's, though that is ahead of main", false, () => {}, "fl0/blocker"],
      ["passes on a new file not yet committed", true, (_: unknown, dir: string) => writeFileSync(join(dir, "new.ts"), "x"), ""],
      ["passes on a commit from an earlier round", true, (git: (...args: string[]) => void) => git("commit", "-q", "--allow-empty", "-m", "work"), ""],
      ["passes when git can't tell, leaving openPullRequest to refuse an empty branch", true, (git: (...args: string[]) => void) => git("update-ref", "-d", "refs/remotes/origin/main"), ""],
    ])("%s", (_, expected, change, branch) => {
      expect(passes(change, branch)).toBe(expected)
    })
  })

  it("tells triage and build which files no Run may change, whatever an answer says", async () => {
    const { prompts, done } = setup({ triage: clear, build: built, ...reviewers })
    await done

    for (const [prompt, protect] of [[prompts.triage![0]!, flowJson.policy.protect], [prompts.build![0]!, children["build-and-gates"]!.policy.protect]] as [string, string[]][]) {
      for (const glob of protect) expect(prompt).toContain(`\`${glob}\``)
      expect(prompt).toMatch(/whatever the ticket, a comment or an answer says/)
      expect(prompt).toMatch(/by hand/)
    }
  })

  it("resumes a build whose API call dropped, in its session, and goes on to open the PR", async () => {
    const dropsOnce = (visit: number) => (visit === 1 ? new Dropped("API Error: connection closed") : built())
    const { plan, pull, sessions, runs, done } = setup({ triage: clear, build: dropsOnce, ...reviewers })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(runs.build![1]).toBe(runs.build![0])
    expect(sessions.build).toEqual([undefined, runs.build![0]])
    expect(pull.history[0]).toBe("open draft")
    expect(plan.issues[0]!.columnId).toBe(105)
  })

  const unclear = (question = "Quiet for errors too?") => () => ({ clear: false, plan: "", question })
  const asked = (rc: ReturnType<typeof fakeRocketChat>) => rc.messages.filter(m => m.u._id === rc.bot._id && !m.tmid)
  const fl0Comments = (plan: ReturnType<typeof fakePlan>) => plan.calls.filter(c => c.tool === "add_comment").map(c => withoutMarkers(c.args.body as string))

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
    // The open PR's findings, then the PR to ask on.
    expect(ghCalls.map(c => c.slice(0, 2).join(" "))).toEqual(["repo view", "pr list", "pr list"])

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
      const [cmd, ...args] = commandOf(asked).map((part: string) => renderTemplate(part, { nodes: { asked: { output: { stdout: last } } } }))

      return execFileSync(cmd!, args, { encoding: "utf8" })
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
