import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Gh, GhResult } from "./gh.ts"
import { execaGh, repoFromRemote } from "./gh.ts"
import { createGithub, parseCommand } from "./index.ts"

const REPO = "acme/widgets"

type Call = { args: string[]; env?: Record<string, string> }
type Reply = GhResult | ((args: string[]) => GhResult)

const ok = (value: unknown): GhResult => ({ exitCode: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" })
const fail = (stderr: string, exitCode = 1, stdout = ""): GhResult => ({ exitCode, stdout, stderr })

// Answers each gh call from the first route whose prefix matches its args; a route given a list replies in turn.
function stubGh(routes: [string, Reply | Reply[]][]): { gh: Gh; calls: Call[] } {
  const calls: Call[] = []
  const queues = routes.map(([prefix, reply]) => [prefix, Array.isArray(reply) ? [...reply] : reply] as const)

  const gh: Gh = async (args, env) => {
    calls.push({ args, env })
    const line = args.join(" ")
    const route = queues.find(([prefix]) => line.startsWith(prefix))
    if (!route) return fail(`unstubbed: ${line}`)
    const reply = Array.isArray(route[1]) ? (route[1].length > 1 ? route[1].shift()! : route[1][0]!) : route[1]

    return typeof reply === "function" ? reply(args) : reply
  }

  return { gh, calls }
}

// A Flow run sets FL0_GITHUB_ACCOUNT for its gates, which would send the stub gh an auth call it doesn't answer.
beforeEach(() => vi.stubEnv("FL0_GITHUB_ACCOUNT", ""))
afterEach(() => vi.unstubAllEnvs())

const connected: [string, Reply][] = [["repo view", ok({ nameWithOwner: REPO })]]

function adapter(routes: [string, Reply | Reply[]][], extra: Parameters<typeof createGithub>[0] = {}) {
  const stub = stubGh([...connected, ...routes])
  const sleeps: number[] = []
  let clock = 0
  const github = createGithub({
    repo: REPO, gh: stub.gh, now: () => clock,
    sleep: async ms => { sleeps.push(ms); clock += ms },
    ...extra,
  })

  return { github, calls: stub.calls, sleeps }
}

// Parses input the way a store node's caller does, then runs the op.
async function runOp(github: ReturnType<typeof createGithub>, name: string, args: Record<string, unknown>): Promise<any> {
  const op = github.ops[name]!
  const output = await op.run(op.input.parse(args))

  return op.output.parse(output)
}

describe("repoFromRemote", () => {
  it("reads owner/repo from SSH host aliases and https remotes", () => {
    expect(repoFromRemote("git@me.github.com:acme/widgets.git")).toBe("acme/widgets")
    expect(repoFromRemote("https://github.com/acme/widgets")).toBe("acme/widgets")
    expect(repoFromRemote("https://github.com/acme/widgets.git\n")).toBe("acme/widgets")
  })
})

describe("connect", () => {
  it("acts as the configured account through GH_TOKEN, leaving gh's active account alone", async () => {
    const { github, calls } = adapter([["auth token", ok("tok-123\n")]], { account: "someone" })
    await github.connect()

    expect(calls[0]!.args).toEqual(["auth", "token", "--hostname", "github.com", "--user", "someone"])
    expect(calls[1]!.args.slice(0, 3)).toEqual(["repo", "view", REPO])
    expect(calls[1]!.env).toEqual({ GH_TOKEN: "tok-123" })
  })

  it("fails without leaking anything when the account has no gh login", async () => {
    const { github } = adapter([["auth token", fail("no oauth token found")]], { account: "ghost" })

    await expect(github.connect()).rejects.toThrow("gh has no login for account ghost")
  })

  it("says gh can't be run, not that the account has no login, when gh is missing", async () => {
    const { github } = adapter([["auth token", fail("sh: gh: command not found", 127)]], { account: "ghost" })

    const err = await github.connect().catch((e: Error) => e)
    expect(String(err)).toMatch(/gh can't be run \(not found on PATH, exit 127\)/)
    expect(String(err)).not.toMatch(/no login/)
  })

  it("says gh can't be run when the repo check finds no gh", async () => {
    const { gh } = stubGh([["repo view", fail("", 127)]])
    const github = createGithub({ repo: REPO, gh })

    await expect(github.connect()).rejects.toThrow(/gh can't be run \(not found on PATH, exit 127\)/)
  })
})

describe("execaGh", () => {
  it("reports a gh that isn't on PATH as exit 127", async () => {
    const result = await execaGh(["--version"], { PATH: "/nonexistent" })

    expect(result.exitCode).toBe(127)
    expect(result.stderr).toMatch(/not found/)
  })

  it("doesn't report a gh killed by a signal as missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-gh-"))
    try {
      writeFileSync(join(dir, "gh"), "#!/bin/sh\necho dying >&2\nkill -TERM $$\n")
      chmodSync(join(dir, "gh"), 0o755)

      const result = await execaGh(["--version"], { PATH: dir })

      expect(result.exitCode).not.toBe(127)
      expect(result.stderr).not.toMatch(/not found/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("openPullRequest", () => {
  it("opens a PR from store node args, which are all strings", async () => {
    const { github, calls } = adapter([
      ["pr list", ok([])],
      ["pr create", ok("Creating pull request...\nhttps://github.com/acme/widgets/pull/42\n")],
    ])

    const out = await runOp(github, "openPullRequest", { head: "fl0/FL0-9", title: "FL0-9: fix it", draft: "true" })

    expect(out).toEqual({ number: 42, url: "https://github.com/acme/widgets/pull/42", created: true })
    expect(calls.find(c => c.args[1] === "create")!.args).toEqual([
      "pr", "create", "--repo", REPO, "--head", "fl0/FL0-9", "--base", "main", "--title", "FL0-9: fix it", "--body", "", "--draft",
    ])
  })

  it("returns the PR already open for the branch, so a retried node doesn't fail", async () => {
    const existing = { number: 7, title: "t", url: "https://github.com/acme/widgets/pull/7", headRefName: "b", baseRefName: "main", state: "OPEN", isDraft: false, author: { login: "a" } }
    const { github, calls } = adapter([["pr list", ok([existing])]])

    expect(await runOp(github, "openPullRequest", { head: "b", title: "t" })).toEqual({ number: 7, url: existing.url, created: false })
    expect(calls.some(c => c.args[1] === "create")).toBe(false)
  })

  it("reports gh's error", async () => {
    const { github } = adapter([["pr list", ok([])], ["pr create", fail("head branch not found")]])

    await expect(runOp(github, "openPullRequest", { head: "b", title: "t" })).rejects.toThrow(/gh pr create exited 1: head branch not found/)
  })
})

describe("comment, react, requestReviewer, listPullRequests", () => {
  it("comments on a PR with the body as a raw field", async () => {
    const { github, calls } = adapter([["api --method POST", ok({ id: 9, html_url: "https://x/9" })]])

    expect(await runOp(github, "comment", { number: "12", body: "@file looks fine" })).toEqual({ id: 9, url: "https://x/9" })
    expect(calls.at(-1)!.args).toEqual(["api", "--method", "POST", `repos/${REPO}/issues/12/comments`, "-f", "body=@file looks fine"])
  })

  it("reacts to issue and review comments at their own endpoints", async () => {
    const { github, calls } = adapter([["api --method POST", ok({ id: 1, content: "eyes" })]])

    await runOp(github, "react", { commentId: "5", content: "eyes" })
    await runOp(github, "react", { commentId: "6", content: "+1", kind: "review" })

    expect(calls.filter(c => c.args[0] === "api").map(c => c.args[3])).toEqual([
      `repos/${REPO}/issues/comments/5/reactions`, `repos/${REPO}/pulls/comments/6/reactions`,
    ])
    expect(() => github.ops.react!.input.parse({ commentId: 1, content: "thumbsup" })).toThrow()
  })

  it("requests reviewers from a comma-separated string", async () => {
    const { github, calls } = adapter([["pr edit", ok("")]])

    expect(await runOp(github, "requestReviewer", { number: 3, reviewers: "ann, bob" })).toEqual({ number: 3, reviewers: ["ann", "bob"] })
    expect(calls.at(-1)!.args).toEqual(["pr", "edit", "3", "--repo", REPO, "--add-reviewer", "ann,bob"])
  })

  it("lists pull requests in a flat shape", async () => {
    const { github, calls } = adapter([["pr list", ok([
      { number: 1, title: "A", url: "u", headRefName: "h", baseRefName: "main", state: "OPEN", isDraft: true, author: { login: "ann" } },
    ])]])

    expect(await runOp(github, "listPullRequests", { label: "fl0" })).toEqual({
      pullRequests: [{ number: 1, title: "A", url: "u", head: "h", base: "main", state: "OPEN", draft: true, author: "ann" }],
    })
    expect(calls.at(-1)!.args).toContain("--label")
  })
})

describe("readChecks", () => {
  const check = (bucket: string, name = "test") => ({ name, workflow: "ci", state: bucket.toUpperCase(), bucket, link: "l" })

  it("waits while checks are pending, then returns them", async () => {
    const { github, sleeps } = adapter([["pr checks", [
      fail("", 8, JSON.stringify([check("pending")])),
      fail("", 8, JSON.stringify([check("pass", "lint"), check("pending")])),
      ok([check("pass", "lint"), check("pass")]),
    ]]])

    const out = await runOp(github, "readChecks", { number: "4", intervalSec: "10" })

    expect(out.state).toBe("pass")
    expect(out.checks).toHaveLength(2)
    expect(sleeps).toEqual([10_000, 10_000])
  })

  it("returns failures, which gh reports with exit code 1", async () => {
    const { github } = adapter([["pr checks", fail("", 1, JSON.stringify([check("pass"), check("fail", "lint")]))]])

    expect((await runOp(github, "readChecks", { number: 4 })).state).toBe("fail")
  })

  it("waits a grace period for CI to report its first check", async () => {
    const { github, sleeps } = adapter([["pr checks", [
      fail("no checks reported on the 'b' branch"),
      ok([check("pass")]),
    ]]])

    expect((await runOp(github, "readChecks", { number: 4 })).state).toBe("pass")
    expect(sleeps).toHaveLength(1)
  })

  it("gives up after the timeout and says the checks are still pending", async () => {
    const { github, sleeps } = adapter([["pr checks", fail("", 8, JSON.stringify([check("pending")]))]])

    const out = await runOp(github, "readChecks", { number: 4, timeoutSec: 60, intervalSec: 15 })

    expect(out.state).toBe("pending")
    expect(sleeps).toHaveLength(4)
  })

  it("says none when a repo has no CI", async () => {
    const { github } = adapter([["pr checks", fail("no checks reported on the 'b' branch")]])

    expect(await runOp(github, "readChecks", { number: 4, graceSec: 0 })).toEqual({ state: "none", checks: [] })
  })
})

describe("parseCommand", () => {
  it("recognises the change:, ticket: and no: prefixes", () => {
    expect(parseCommand("change: rename the flag")).toEqual({ command: "change", text: "rename the flag" })
    expect(parseCommand("  Ticket: split out the docs")).toEqual({ command: "ticket", text: "split out the docs" })
    expect(parseCommand("no: leave it")).toEqual({ command: "no", text: "leave it" })
    expect(parseCommand("looks good, no changes")).toBeUndefined()
  })
})

describe("trigger config", () => {
  it("accepts the string forms a trigger node's config holds", () => {
    const { github } = adapter([])

    expect(github.triggers["pr.comment"]!.config.parse({ commandsOnly: "false" })).toEqual({ commandsOnly: false })
    expect(github.triggers["pr.review"]!.config.parse({ states: "APPROVED, CHANGES_REQUESTED" })).toEqual({ states: ["APPROVED", "CHANGES_REQUESTED"] })
    expect(() => github.triggers["pr.review"]!.config.parse({ states: "LGTM" })).toThrow()
  })
})

describe("triggers", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  // Starts a trigger, lets its first (priming) poll run, then one more poll a minute later.
  async function twoPolls(github: ReturnType<typeof createGithub>, name: string, config: Record<string, unknown>) {
    const fired: unknown[] = []
    const t = github.triggers[name]!
    const stop = t.watch(t.config.parse(config), p => void fired.push(t.payload.parse(p)))
    await vi.advanceTimersByTimeAsync(0)
    const afterPrime = fired.length
    await vi.advanceTimersByTimeAsync(60_000)
    stop()

    return { fired, afterPrime }
  }

  it("issue.labelled fires for new label events only", async () => {
    const event = (id: number, label: string) => ({
      id, event: "labeled", label: { name: label }, actor: { login: "ann" },
      issue: { number: id, title: `Issue ${id}`, html_url: `https://x/issues/${id}` },
    })
    const { github } = adapter([["api repos/acme/widgets/issues/events", [
      ok([event(1, "fl0")]),
      ok([event(2, "fl0"), event(3, "bug"), event(1, "fl0")]),
    ]]])

    const { fired, afterPrime } = await twoPolls(github, "issue.labelled", { label: "fl0" })

    expect(afterPrime).toBe(0)
    expect(fired).toEqual([{ issue: { number: 2, title: "Issue 2", url: "https://x/issues/2", isPullRequest: false }, label: "fl0", actor: "ann" }])
  })

  it("pr.comment fires for command comments on PRs, from the conversation and the diff", async () => {
    const comment = (id: number, body: string, path = "pull") => ({
      id, body, user: { login: "ann" }, created_at: "", html_url: `https://x/${path}/5#c${id}`, issue_url: `https://api/issues/5`,
    })
    const { github } = adapter([
      ["api repos/acme/widgets/issues/comments", [ok([]), ok([comment(1, "change: use zod"), comment(2, "nice"), comment(3, "no: stop", "issues")])]],
      ["api repos/acme/widgets/pulls/comments", [ok([]), ok([{ ...comment(4, "ticket: follow up"), pull_request_url: "https://api/pulls/5" }])]],
    ])

    const { fired } = await twoPolls(github, "pr.comment", {})

    expect(fired).toEqual([
      expect.objectContaining({ number: 5, commentId: 1, kind: "issue", command: "change", text: "use zod" }),
      expect.objectContaining({ number: 5, commentId: 4, kind: "review", command: "ticket", text: "follow up" }),
    ])
  })

  it("pr.review fires for new reviews in the chosen states", async () => {
    const pr = (reviews: { id: string; state: string }[]) => ({
      number: 8, url: "u", headRefName: "h", headRefOid: "s", statusCheckRollup: [],
      reviews: reviews.map(r => ({ ...r, author: { login: "bob" }, body: "", submittedAt: "" })),
    })
    const { github } = adapter([["pr list", [
      ok([pr([{ id: "r1", state: "COMMENTED" }])]),
      ok([pr([{ id: "r1", state: "COMMENTED" }, { id: "r2", state: "CHANGES_REQUESTED" }, { id: "r3", state: "COMMENTED" }])]),
    ]]])

    const { fired } = await twoPolls(github, "pr.review", { states: ["CHANGES_REQUESTED"] })

    expect(fired).toEqual([{ number: 8, url: "u", head: "h", reviewId: "r2", state: "CHANGES_REQUESTED", author: "bob", body: "" }])
  })

  it("checks.failed fires once per failing head commit", async () => {
    const pr = (sha: string, conclusion: string) => ({
      number: 8, url: "u", headRefName: "h", headRefOid: sha, reviews: [],
      statusCheckRollup: [
        { __typename: "CheckRun", name: "test", conclusion, detailsUrl: "d" },
        { __typename: "StatusContext", context: "deploy", state: "SUCCESS", targetUrl: "t" },
      ],
    })
    const { github } = adapter([["pr list", [ok([pr("a", "FAILURE")]), ok([pr("b", "FAILURE")])]]])

    const { fired } = await twoPolls(github, "checks.failed", {})

    expect(fired).toEqual([{ number: 8, url: "u", head: "h", sha: "b", failed: [{ name: "test", link: "d" }] }])
  })

  it("main.pushed fires when the branch moves", async () => {
    const tip = (sha: string) => ok({ commit: { sha, html_url: `https://x/${sha}`, commit: { message: `m ${sha}` } } })
    const { github } = adapter([["api repos/acme/widgets/branches/main", [tip("a"), tip("b")]]])

    const { fired } = await twoPolls(github, "main.pushed", {})

    expect(fired).toEqual([{ branch: "main", sha: "b", message: "m b", url: "https://x/b" }])
  })

  it("keeps polling after a failed poll and reports the error", async () => {
    const errors: string[] = []
    const { github } = adapter([["api repos/acme/widgets/branches/main", [fail("rate limited"), ok({ commit: { sha: "a", html_url: "", commit: { message: "" } } })]]], {
      onError: err => errors.push(err.message),
    })

    const { fired } = await twoPolls(github, "main.pushed", {})

    expect(errors).toEqual([expect.stringContaining("rate limited")])
    expect(fired).toEqual([])
  })

  it("stops polling when unwatched", async () => {
    const { github, calls } = adapter([["api repos/acme/widgets/branches/main", ok({ commit: { sha: "a", html_url: "", commit: { message: "" } } })]])
    const t = github.triggers["main.pushed"]!
    const stop = t.watch(t.config.parse({}), () => {})
    await vi.advanceTimersByTimeAsync(0)
    stop()
    const count = calls.length
    await vi.advanceTimersByTimeAsync(300_000)

    expect(calls.length).toBe(count)
  })
})
