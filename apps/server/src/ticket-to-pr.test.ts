import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type GhResult, type GithubOptions, MatrixClient, createGithub, createItsaplan, createMatrix } from "@fl0/adapters"
import { fakeHomeserver, fakePlan } from "@fl0/adapters/testing"
import { Engine, type Executor, MemoryEventLog, type NodeResult, StoreExecutor, type Workspaces, basicExecutors } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-ticket-to-pr.json", import.meta.url), "utf8"))
const ok = (value: unknown): GhResult => ({ exitCode: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" })

// The real Flow and store nodes; agents, scripts and gates are stand-ins that answer by node id.
function setup(agents: Record<string, (visit: number) => unknown>, gateExits: number[] = [0], changed = "apps/server/src/cli.ts\n") {
  const plan = fakePlan()
  const issue = plan.add({ title: "Add a --quiet flag", description: "fl0 run prints every event; --quiet prints only the outcome." })
  const ghCalls: string[][] = []
  // fl0's GitHub App, without a key or the network: it commits and pushes, and push hands git its token.
  const app = { token: async () => "ghs_test", identity: async () => ({ name: "fl0-app[bot]", email: "1+fl0-app[bot]@users.noreply.github.com" }) }
  const gitCalls: string[][] = []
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
      if (line.startsWith("pr list")) return ok([])
      if (line.startsWith("pr create")) return ok("https://github.com/moonthug/fl0/pull/7\n")
      if (line.startsWith("pr edit 7")) return ok("https://github.com/moonthug/fl0/pull/7\n")
      if (line.startsWith("api --method POST repos/moonthug/fl0/issues/7/comments")) return ok({ id: 1, html_url: "https://github.com/moonthug/fl0/pull/7#issuecomment-1" })
      // The screenshots branch, through GitHub's git API: new on the first publish.
      if (line === "api repos/moonthug/fl0/git/ref/heads/fl0-review-shots") return { exitCode: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }
      if (line.startsWith("api --method POST repos/moonthug/fl0/git/blobs")) return ok({ sha: "b1" })
      if (line.startsWith("api --method POST repos/moonthug/fl0/git/trees")) return ok({ sha: "t1" })
      if (line.startsWith("api --method POST repos/moonthug/fl0/git/commits")) return ok({ sha: "c9" })
      if (line.startsWith("api --method POST repos/moonthug/fl0/git/refs")) return ok({})

      return { exitCode: 1, stdout: "", stderr: `unstubbed ${line}` }
    },
  })
  const hs = fakeHomeserver()
  const matrix = createMatrix({ client: async () => new MatrixClient({ homeserver: hs.homeserver, token: hs.token }, hs.fetch), pollIntervalSec: 3600 })
  const adapters = { github, itsaplan: createItsaplan({ client: async () => plan.client }), matrix }

  const visits: Record<string, number> = {}
  const commands: string[][] = []
  const scripts: string[] = []
  const prompts: Record<string, string[]> = {}
  const visit = (id: string) => (visits[id] = (visits[id] ?? 0) + 1)
  const agent: Executor<"agent"> = {
    run: async (node, ctx): Promise<NodeResult> => {
      ;(prompts[node.id] ??= []).push(renderTemplate(node.prompt, ctx.data))
      // The browser review saves a screenshot per round, as the real one does in .fl0/review/.
      if (node.id === "browser-review") {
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

      return { kind: "finished", output: { exitCode: 0, stdout: node.id === "scope" ? changed : "", durationMs: 1 } }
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
  const engine = new Engine({ log, workspaces, executors: { ...basicExecutors, agent, script, gate, store: new StoreExecutor(adapters) } })
  const flow = Flow.parse(flowJson)
  const comments = [{ id: 1, body: "Errors still print under --quiet.", author: "alex", createdAt: "2026-12-10T12:00:00Z", replyTo: null }]
  const trigger = { issue: { key: issue.identifier, title: issue.title, description: issue.description, comments } }
  const runId = engine.start(flow, trigger)

  return { plan, hs, issue, gitCalls, ghCalls, visits, commands, scripts, prompts, adapters, done: engine.run(runId) }
}

describe("fl0-ticket-to-pr", () => {
  // A Flow run sets FL0_GITHUB_ACCOUNT or FL0_GITHUB_APP_* for its gates, which would send the stub gh an auth call it doesn't answer.
  beforeEach(() => {
    for (const name of ["FL0_GITHUB_ACCOUNT", "FL0_GITHUB_APP_ID", "FL0_GITHUB_APP_KEY", "FL0_GITHUB_APP_INSTALLATION"]) vi.stubEnv(name, "")
  })
  afterEach(() => vi.unstubAllEnvs())

  const clear = () => ({ clear: true, plan: "Add the flag in cli.ts and test it.", question: "" })
  const built = () => ({ summary: "Add --quiet to fl0 run", files: ["apps/server/src/cli.ts"] })
  const approve = () => ({ approved: true, findings: [], summary: "Matches the ticket." })
  const reject = () => ({ approved: false, findings: ["--quiet still prints node lines"], summary: "Not yet." })

  it("validates against the real adapters", () => {
    const { adapters } = setup({})

    expect(validateFlow(flowJson, { adapters })).toMatchObject({ ok: true })
  })

  const browserReject = () => ({ ...reject(), screenshots: ["/tmp/review/1-quiet.png"] })
  const reviewers = { review: approve, "code-review": approve, "browser-review": () => ({ ...approve(), screenshots: [] }) }
  const prComment = (ghCalls: string[][]) => ghCalls.find(c => c[0] === "api" && c[3]?.endsWith("/comments"))

  it("takes a clear ticket to In Progress, builds it until the gates pass, pushes and links the PR, then moves the ticket to In Review", async () => {
    const { plan, issue, ghCalls, visits, commands, scripts, done } = setup({ triage: clear, build: built, ...reviewers }, [1, 0])

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits.build).toBe(2)
    expect(plan.calls.filter(c => c.tool === "update_issue").map(c => c.args.columnId)).toEqual([102, 105])
    expect(plan.issues[0]!.columnId).toBe(105)
    expect(scripts).toEqual(["install", "scope", "publish"])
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

  it("shows every round's browser screenshots in the PR description, published to the screenshots branch", async () => {
    const { ghCalls, prompts, done } = setup(
      { triage: clear, build: built, ...reviewers, "browser-review": (n: number) => (n === 1 ? browserReject() : { ...approve(), screenshots: [] }) },
      [0],
      "apps/web/src/App.tsx\n",
    )

    expect(await done).toMatchObject({ status: "succeeded" })
    const create = ghCalls.find(c => c[1] === "create")!
    const body = create[create.indexOf("--body") + 1]!
    const raw = "https://raw.githubusercontent.com/moonthug/fl0/c9/pr/fl0/TST-1/"
    expect(body).toMatch(/## Screenshots\n\n\*\*r1-palette\.png\*\*/)
    expect(body).toContain(`![r1-palette.png](${raw}`)
    expect(body).toContain("r2-palette.png")
    expect(ghCalls.filter(c => c.join(" ").includes("git/blobs"))).toHaveLength(2)
    expect(prompts["browser-review"]![0]).toMatch(/Leave earlier rounds' screenshots in place/)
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

  it.each([["review", "review-fail"], ["code-review", "code-fail"], ["browser-review", "browser-fail"]])(
    "stops without pushing when the %s keeps rejecting",
    async (reviewer, edge) => {
      const { visits, scripts, ghCalls, done } = setup({ triage: clear, build: built, ...reviewers, [reviewer]: browserReject }, [0], "apps/web/src/App.tsx\n")

      expect(await done).toMatchObject({ status: "stuck", reason: expect.stringContaining(edge) })
      expect(visits).toMatchObject({ build: 3, [reviewer]: 3 })
      expect(scripts).not.toContain("publish")
      expect(ghCalls).toEqual([])
    },
  )

  it("asks on the ticket, then blocks it and assigns it to Alex, when triage finds it unclear", async () => {
    const { plan, hs, ghCalls, visits, done } = setup({ triage: () => ({ clear: false, plan: "", question: "Quiet for errors too?" }), build: built })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(visits.build).toBeUndefined()
    expect(plan.issues[0]).toMatchObject({ columnId: 106, assigneeUserId: "u-person" })
    expect(plan.calls.find(c => c.tool === "add_comment")!.args.body).toContain("Quiet for errors too?")
    expect(ghCalls).toEqual([])

    const asked = hs.timeline.filter(e => e.type === "m.room.message")
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ room: flowJson.nodes.find((n: { id: string }) => n.id === "matrix-ask").args.room, sender: hs.bot })
    expect(asked[0]!.content.body).toMatch(/TST-1.*needs an answer[\s\S]*Quiet for errors too\?/)
  })

  it("shows the ticket's comments to triage and build, and tells triage an answer there settles its question", async () => {
    const { prompts, done } = setup({ triage: clear, build: built, ...reviewers })

    await done
    for (const id of ["triage", "build"]) expect(prompts[id]![0]).toContain("Errors still print under --quiet.")
    expect(prompts.triage![0]).toMatch(/answer in the comments settles/)
  })

  it("asks in #fl0 only when triage has a question", async () => {
    const { hs, done } = setup({ triage: clear, build: built, ...reviewers })

    expect(await done).toMatchObject({ status: "succeeded" })
    expect(hs.timeline).toEqual([])
  })
})
