import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Gh, GhResult } from "./gh.ts"
import { execaGh, repoFromRemote } from "./gh.ts"
import { createGithub, type Git, parseCommand } from "./index.ts"
import { OpRefused } from "../adapter.ts"
import { appRoutes, keyPath, stubApi } from "./stub-api.test-helpers.ts"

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
beforeEach(() => {
  for (const name of ["FL0_GITHUB_SIGN_COMMITS", "FL0_GITHUB_ACCOUNT", "FL0_GITHUB_APP_ID", "FL0_GITHUB_APP_KEY", "FL0_GITHUB_APP_INSTALLATION"]) vi.stubEnv(name, "")
})
afterEach(() => vi.unstubAllEnvs())

const connected: [string, Reply][] = [["repo view", ok({ nameWithOwner: REPO, defaultBranchRef: { name: "main" } })]]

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
async function runOp(github: ReturnType<typeof createGithub>, name: string, args: Record<string, unknown>, key = "run1:node:0"): Promise<any> {
  const op = github.ops[name]!
  const output = await op.run(op.input.parse(args), { key, signal: new AbortController().signal })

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

  it("refuses a signing mode it doesn't know", async () => {
    vi.stubEnv("FL0_GITHUB_SIGN_COMMITS", "gpg")
    const { github } = adapter([])

    await expect(github.connect()).rejects.toThrow("github: FL0_GITHUB_SIGN_COMMITS is gpg; use off or github")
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
      ["api repos/acme/widgets/compare", ok({ ahead_by: 1 })],
      ["pr create", ok("Creating pull request...\nhttps://github.com/acme/widgets/pull/42\n")],
    ])

    const out = await runOp(github, "openPullRequest", { head: "fl0/FL0-9", title: "FL0-9: fix it", draft: "true" })

    expect(out).toEqual({ number: 42, url: "https://github.com/acme/widgets/pull/42", created: true })
    expect(calls.find(c => c.args[1] === "create")!.args).toEqual([
      "pr", "create", "--repo", REPO, "--head", "fl0/FL0-9", "--base", "main", "--title", "FL0-9: fix it", "--body", "", "--draft",
    ])
  })

  it.each([
    ["the blocker's branch it stacks on", "fl0/FL0-1", "fl0/FL0-1"],
    ["main when base is left empty, as an unstacked ticket's Run renders it", "", "main"],
  ])("opens the PR against %s", async (_, base, sent) => {
    const { github, calls } = adapter([
      ["pr list", ok([])],
      ["api repos/acme/widgets/compare", ok({ ahead_by: 1 })],
      ["pr create", ok("https://github.com/acme/widgets/pull/43\n")],
    ])

    await runOp(github, "openPullRequest", { head: "fl0/FL0-2", base, title: "t" })

    const args = calls.find(c => c.args[1] === "create")!.args
    expect(args[args.indexOf("--base") + 1]).toBe(sent)
    expect(calls.find(c => c.args.join(" ").includes("/compare/"))!.args.join(" ")).toContain(`/compare/${encodeURIComponent(sent)}...`)
  })

  it("returns the PR already open for the branch, so a retried node doesn't fail", async () => {
    const existing = { number: 7, title: "t", url: "https://github.com/acme/widgets/pull/7", headRefName: "b", baseRefName: "main", state: "OPEN", isDraft: false, author: { login: "a" } }
    const { github, calls } = adapter([["pr list", ok([existing])]])

    expect(await runOp(github, "openPullRequest", { head: "b", title: "t" })).toEqual({ number: 7, url: existing.url, created: false })
    expect(calls.some(c => c.args[1] === "create")).toBe(false)
    expect(calls.some(c => c.args.join(" ").includes("/compare/"))).toBe(false)
  })

  it("refuses a head with no commits ahead of its base, in its own words, without calling gh pr create", async () => {
    const { github, calls } = adapter([["pr list", ok([])], ["api repos/acme/widgets/compare", ok({ ahead_by: 0 })]])

    const refused = await runOp(github, "openPullRequest", { head: "fl0/FL0-9", base: "release/1", title: "t" }).catch(e => e)
    expect(refused).toBeInstanceOf(OpRefused)
    expect(refused.message).toBe("github: fl0/FL0-9 has no commits that release/1 lacks, so there is nothing to open a pull request for")
    expect(calls.map(c => c.args)).toContainEqual(["api", "repos/acme/widgets/compare/release%2F1...fl0%2FFL0-9"])
    expect(calls.some(c => c.args[1] === "create")).toBe(false)
  })

  it("gives a new PR its labels", async () => {
    const { github, calls } = adapter([["pr list", ok([])], ["api repos/acme/widgets/compare", ok({ ahead_by: 1 })], ["pr create", ok("https://github.com/acme/widgets/pull/42\n")]])

    await runOp(github, "openPullRequest", { head: "b", title: "t", labels: "self-improvement, experiment" })
    expect(calls.find(c => c.args[1] === "create")!.args.slice(-4)).toEqual(["--label", "self-improvement", "--label", "experiment"])
  })

  it("reports gh's error", async () => {
    const { github } = adapter([["pr list", ok([])], ["api repos/acme/widgets/compare", ok({ ahead_by: 1 })], ["pr create", fail("head branch not found")]])

    await expect(runOp(github, "openPullRequest", { head: "b", title: "t" })).rejects.toThrow(/gh pr create exited 1: head branch not found/)
  })
})

describe("openPullRequest on a PR that's already open", () => {
  const open = (isDraft: boolean) => [{ number: 7, title: "old", url: "https://github.com/acme/widgets/pull/7", headRefName: "f", baseRefName: "main", state: "OPEN", isDraft, author: null }]
  const args = { head: "f", title: "New title", body: "The whole change", draft: "true", update: "true" }

  it("puts it back to draft and gives it the new title and description", async () => {
    const { github, calls } = adapter([["pr list", ok(open(false))], ["pr ready", ok("")], ["api --method PATCH repos/acme/widgets/pulls/7", ok({})]])

    expect(await runOp(github, "openPullRequest", args)).toEqual({ number: 7, url: "https://github.com/acme/widgets/pull/7", created: false })
    expect(calls.map(c => c.args)).toContainEqual(["pr", "ready", "7", "--repo", REPO, "--undo"])
    expect(calls.map(c => c.args)).toContainEqual(["api", "--method", "PATCH", "repos/acme/widgets/pulls/7", "-f", "title=New title", "-f", "body=The whole change"])
  })

  it("adds the labels to a PR already open", async () => {
    const { github, calls } = adapter([["pr list", ok(open(true))], ["pr edit", ok("")]])

    await runOp(github, "openPullRequest", { ...args, update: "false", labels: "self-improvement" })
    expect(calls.map(c => c.args)).toContainEqual(["pr", "edit", "7", "--repo", REPO, "--add-label", "self-improvement"])
  })

  it("leaves a draft a draft, and the description alone unless told to update it", async () => {
    const { github, calls } = adapter([["pr list", ok(open(true))]])

    await runOp(github, "openPullRequest", { ...args, update: "false" })
    expect(calls.some(c => c.args[1] === "ready" || c.args.includes("PATCH"))).toBe(false)
  })
})

describe("readyPullRequest", () => {
  it("marks a draft ready for review", async () => {
    const { github, calls } = adapter([["pr ready", ok("")]])

    expect(await runOp(github, "readyPullRequest", { number: "7" })).toEqual({ number: 7 })
    expect(calls.at(-1)!.args).toEqual(["pr", "ready", "7", "--repo", REPO])
  })
})

describe("postReview", () => {
  const PULL = "repos/acme/widgets/pulls/7"
  const SHA = "a".repeat(40)
  // cli.ts shows lines 10-13 of its new version, 11 and 12 added; logo.png has no patch, as GitHub gives for a binary file.
  const files = [[
    { filename: "src/cli.ts", patch: "@@ -10,3 +10,4 @@ run\n a\n-b\n+B\n+C\n d\n\\ No newline at end of file" },
    { filename: "logo.png" },
  ]]
  const posted: any[] = []
  beforeEach(() => void posted.splice(0))
  const post = (args: string[]) => {
    posted.push(JSON.parse(readFileSync(args[args.indexOf("--input") + 1]!, "utf8")))

    return ok({ id: 55, html_url: "https://github.com/acme/widgets/pull/7#pullrequestreview-55" })
  }
  // GitHub gives each line comment an id of its own, in an order it doesn't promise.
  const comments = () => ok([posted.at(-1).comments.map((c: any, i: number) => ({ id: 900 + i, body: c.body })).reverse()])
  const routes: [string, Reply | Reply[]][] = [
    [`api --paginate --slurp ${PULL}/files`, ok(files)],
    [`api --method POST ${PULL}/reviews`, post],
    [`api --paginate --slurp ${PULL}/reviews/55/comments`, comments],
  ]
  const review = (extra: Record<string, unknown> = {}) => ({
    number: "7", commit: SHA, name: "Code and tests", approved: "false", summary: "Not yet.", model: "claude-opus-5-5", score: "3", why: "One flag.", findings: "[]", ...extra,
  })
  const onLine = { file: "src/cli.ts", line: 12, body: "C hides errors." }
  const offDiff = { file: "src/cli.ts", line: 40, body: "This caller breaks." }
  const noLine = { body: "No test covers --quiet." }

  it("comments on a finding's line, and keeps one outside the diff or without a line in the body", async () => {
    const { github } = adapter(routes)

    const out = await runOp(github, "postReview", review({ findings: JSON.stringify([offDiff, onLine, noLine]) }))

    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ event: "COMMENT", commit_id: SHA, comments: [{ path: "src/cli.ts", line: 12, side: "RIGHT" }] })
    expect(posted[0].comments[0].body).toMatch(/^C hides errors\./)
    expect(posted[0].body).toMatch(/^\*\*Changes needed\*\* · Code and tests/)
    expect(posted[0].body).toContain("`claude-opus-5-5`, complexity 3/5: One flag.")
    expect(posted[0].body).toContain("Not yet.")
    expect(posted[0].body).toContain("**1.** `src/cli.ts` line 40: This caller breaks.")
    expect(posted[0].body).toContain("**2.** No test covers --quiet.")
    expect(posted[0].body).not.toContain("C hides errors.")
    expect(out).toMatchObject({ approved: false, name: "Code and tests", url: "https://github.com/acme/widgets/pull/7#pullrequestreview-55" })
    expect(out.findings).toEqual([{ id: "r55-1", ...offDiff }, { id: "c900", ...onLine }, { id: "r55-2", ...noLine }])
    expect(out.markdown).toContain("- c900: `src/cli.ts` line 12: C hides errors.")
  })

  it.each([10, 11, 13])("takes line %i, changed or shown around the change, as in the diff", async line => {
    const { github } = adapter(routes)

    await runOp(github, "postReview", review({ findings: JSON.stringify([{ ...onLine, line }]) }))
    expect(posted[0].comments.map((c: any) => c.line)).toEqual([line])
  })

  it.each([["line 14", { file: "src/cli.ts", line: 14, body: "x" }], ["a file without a patch", { file: "logo.png", line: 1, body: "x" }], ["a file not in the PR", { file: "src/other.ts", line: 11, body: "x" }]])("keeps %s in the body", async (_, finding) => {
    const { github } = adapter(routes)

    await runOp(github, "postReview", review({ findings: JSON.stringify([finding]) }))
    expect(posted[0].comments).toEqual([])
    expect(posted[0].body).toContain(`\`${finding.file}\` line ${finding.line}: x`)
  })

  it("puts every finding in the body when GitHub refuses the line comments, so none is lost", async () => {
    const refuse = (args: string[]) => (post(args), fail("gh: Unprocessable Entity (HTTP 422)"))
    const { github } = adapter([routes[0]!, [`api --method POST ${PULL}/reviews`, [refuse, post]], routes[2]!])

    const out = await runOp(github, "postReview", review({ findings: JSON.stringify([onLine, noLine]) }))

    expect(posted).toHaveLength(2)
    expect(posted[1].comments).toEqual([])
    expect(posted[1].body).toContain("**1.** `src/cli.ts` line 12: C hides errors.")
    expect(posted[1].body).toContain("**2.** No test covers --quiet.")
    expect(out.findings.map((f: any) => f.id)).toEqual(["r55-1", "r55-2"])
  })

  it("fails on any other refusal rather than post twice", async () => {
    const { github } = adapter([routes[0]!, [`api --method POST ${PULL}/reviews`, fail("gh: Server Error (HTTP 502)")]])

    await expect(runOp(github, "postReview", review({ findings: JSON.stringify([onLine]) }))).rejects.toThrow("502")
  })

  it("says Approved, and asks for no diff when nothing was found", async () => {
    const { github, calls } = adapter(routes)

    const out = await runOp(github, "postReview", review({ approved: "true", summary: "Reads well." }))

    expect(posted[0].body).toMatch(/^\*\*Approved\*\* · Code and tests/)
    expect(out).toMatchObject({ approved: true, findings: [], markdown: "" })
    expect(calls.some(c => c.args.join(" ").includes("/files"))).toBe(false)
  })

  it("shows each screenshot under the finding that names it, then this round's others, and not an earlier round's", async () => {
    const image = (name: string, fresh: boolean) => ({ name, url: `https://img/${name}`, fresh })
    const images = JSON.stringify([image("r1-old.png", false), image("r2-save.png", true), image("r2-save-2.png", true)])
    const { github } = adapter(routes)

    await runOp(github, "postReview", review({ name: "In the browser", images, findings: JSON.stringify([{ body: "1 Save: see r2-save.png" }]) }))

    const { body } = posted[0]
    expect(body).toContain("1 Save: see r2-save.png\n\n![r2-save.png](https://img/r2-save.png)")
    expect(body).toContain("**r2-save-2.png**\n\n![r2-save-2.png](https://img/r2-save-2.png)")
    expect(body.match(/!\[/g)).toHaveLength(2)
    expect(body).not.toContain("r1-old.png")
  })

  it("says so when the screenshots couldn't be uploaded", async () => {
    const { github } = adapter(routes)

    await runOp(github, "postReview", review({ images: "[]", uploaded: "false" }))
    expect(posted[0].body).toContain("The screenshots couldn't be uploaded.")
  })
})

describe("replyFixed", () => {
  const PULL = "repos/acme/widgets/pulls/7"
  const SHA = "abcdef1".padEnd(40, "0")
  const routes = (reviewComments: unknown[], conversation: unknown[] = []): [string, Reply | Reply[]][] => [
    [`api --paginate --slurp ${PULL}/comments`, ok([reviewComments])],
    [`api --paginate --slurp ${PULL}/reviews`, ok([[{ id: 55, html_url: "https://github.com/acme/widgets/pull/7#pullrequestreview-55" }]])],
    [`api --paginate --slurp repos/acme/widgets/issues/7/comments`, ok([conversation])],
    [`api --method POST`, ok({ id: 1 })],
  ]
  const posts = (calls: Call[]) => calls.filter(c => c.args.includes("POST")).map(c => [c.args[3], c.args.at(-1)])

  it("replies on a fixed line comment's thread, and in one comment for findings from a review's body, naming the commit", async () => {
    const { github, calls } = adapter(routes([{ id: 900, body: "C hides errors." }]))

    const out = await runOp(github, "replyFixed", { number: "7", commit: SHA, fixed: JSON.stringify(["c900", "r55-1", "r55-2"]) })

    expect(posts(calls)).toEqual([
      [`${PULL}/comments/900/replies`, `body=Fixed in ${SHA}.`],
      ["repos/acme/widgets/issues/7/comments", expect.stringContaining(`body=Fixed in ${SHA}:`)],
    ])
    expect(posts(calls)[1]![1]).toContain("- finding 1 of [this review](https://github.com/acme/widgets/pull/7#pullrequestreview-55)")
    expect(posts(calls)[1]![1]).toContain("- finding 2 of")
    expect(out).toEqual({ replied: ["c900", "r55-1", "r55-2"] })
  })

  it("skips findings already answered and ids this PR doesn't have, so a repeat posts nothing", async () => {
    const { github, calls } = adapter(routes(
      [{ id: 900, body: "C hides errors." }, { id: 901, body: "Fixed in 1234567.", in_reply_to_id: 900 }],
      [{ id: 3, body: "Fixed in 1234567:\n\n- finding 1 of [this review](x) <!-- fl0:fixed r55-1 -->" }],
    ))

    expect(await runOp(github, "replyFixed", { number: 7, commit: SHA, fixed: ["c900", "r55-1", "c12", "r9-1", "nonsense"] })).toEqual({ replied: [] })
    expect(posts(calls)).toEqual([])
  })

  it("calls nothing when nothing was fixed, as on the first build", async () => {
    const { github, calls } = adapter([])

    expect(await runOp(github, "replyFixed", { number: 7, commit: SHA, fixed: "[]" })).toEqual({ replied: [] })
    expect(calls.filter(c => c.args[0] === "api")).toEqual([])
  })
})

describe("openFindings", () => {
  const PULL = "repos/acme/widgets/pulls/7"
  const url = (id: number) => `https://github.com/acme/widgets/pull/7#pullrequestreview-${id}`
  const fl0 = (id: number, at: string, heading: string, body = "") => ({ id, state: "COMMENTED", html_url: url(id), submitted_at: at, user: { login: "fl0-app[bot]" }, body: `${heading}\n\nReviewed by \`claude-opus-5-5\`\n\nSummary.${body}` })
  const reviews = [
    fl0(10, "2026-12-20T10:00:00Z", "**Changes needed** · Code and tests", "\n\n**1.** `src/a.ts` line 4: Old body finding"),
    fl0(11, "2026-12-20T10:01:00Z", "**Changes needed** · Against the ticket", "\n\n**1.** Logs link missing\n\n**2.** `src/b.ts`: Masking differs"),
    fl0(12, "2026-12-20T11:00:00Z", "**Approved** · Code and tests"),
    fl0(13, "2026-12-20T11:01:00Z", "**Changes needed** · Second opinion (ChatGPT)"),
    { id: 14, state: "CHANGES_REQUESTED", html_url: url(14), submitted_at: "2026-12-20T12:00:00Z", user: { login: "sam" }, body: "Rename the flag." },
    { id: 15, state: "COMMENTED", html_url: url(15), submitted_at: "2026-12-20T12:05:00Z", user: { login: "ana" }, body: "Looks fine to me." },
  ]
  const comments = [
    { id: 900, pull_request_review_id: 10, path: "src/a.ts", line: 2, body: "Old line finding\n\n<!-- fl0:finding 0 -->" },
    { id: 901, pull_request_review_id: 13, path: "src/c.ts", line: 8, body: "Still open\n\n<!-- fl0:finding 0 -->", html_url: "https://github.com/acme/widgets/pull/7#discussion_r901" },
    { id: 902, pull_request_review_id: 13, path: "src/c.ts", line: 9, body: "Fixed already\n\n<!-- fl0:finding 1 -->" },
    { id: 903, pull_request_review_id: 13, body: "Fixed in 1234567.", in_reply_to_id: 902 },
    { id: 904, pull_request_review_id: 14, path: "src/cli.ts", original_line: 12, body: "Call it --silent" },
  ]
  const conversation = [{ body: "Fixed in 1234567:\n\n- finding 2 of [this review](x) <!-- fl0:fixed r11-2 -->" }]
  const routes = (pages = [comments]): [string, Reply | Reply[]][] => [
    ["pr list --repo acme/widgets --head fl0/PROJ-12 --state open", ok([{ number: 7, title: "PROJ-12", url: "u", body: "", headRefName: "fl0/PROJ-12", baseRefName: "main", state: "OPEN", isDraft: true, author: { login: "fl0-app[bot]" } }])],
    [`api --paginate --slurp ${PULL}/reviews`, ok([reviews])],
    [`api --paginate --slurp ${PULL}/comments`, ok(pages)],
    ["api --paginate --slurp repos/acme/widgets/issues/7/comments", ok([conversation])],
  ]

  it("lists what each reviewer's latest review still asks for, each finding with the id replyFixed takes", async () => {
    const { github } = adapter(routes())

    const out = await runOp(github, "openFindings", { head: "fl0/PROJ-12" })

    expect(out.number).toBe(7)
    expect(out.reviews.map((r: { name: string; approved: boolean }) => [r.name, r.approved])).toEqual([
      ["sam", false], ["Second opinion (ChatGPT)", false], ["Code and tests", true], ["Against the ticket", false],
    ])
    expect(out.findings.map((f: { id?: string; file?: string; line?: number; body: string; author: string }) => [f.id, f.file, f.line, f.body, f.author])).toEqual([
      ["c904", "src/cli.ts", 12, "Call it --silent", "sam"],
      [undefined, undefined, undefined, "Rename the flag.", "sam"],
      ["c901", "src/c.ts", 8, "Still open", "fl0-app[bot]"],
      ["r11-1", undefined, undefined, "Logs link missing", "fl0-app[bot]"],
    ])
    expect(out.markdown).toContain("**Second opinion (ChatGPT)** asks for changes")
    expect(out.markdown).toContain("- c901: `src/c.ts` line 8: Still open")
    expect(out.markdown).not.toContain("Old")
  })

  it("reads every page of comments", async () => {
    const { github } = adapter(routes([comments.slice(0, 2), comments.slice(2)]))

    const out = await runOp(github, "openFindings", { number: 7 })

    expect(out.findings.map((f: { id?: string }) => f.id)).toContain("c904")
  })

  it("has nothing open when the branch has no open pull request", async () => {
    const { github, calls } = adapter([["pr list", ok([])]])

    expect(await runOp(github, "openFindings", { head: "fl0/PROJ-12" })).toEqual({ number: null, reviews: [], findings: [], markdown: "" })
    expect(calls.filter(c => c.args[0] === "api")).toEqual([])
  })
})

describe("readReview", () => {
  const review = {
    state: "CHANGES_REQUESTED", url: "https://x/pull/3#pullrequestreview-1", body: "Only the reviews should change model.\n", author: { login: "ann" },
    comments: { nodes: [
      { path: "flows/a.json", line: 12, originalLine: 12, body: "Drop this." },
      { path: "b.ts", line: null, originalLine: 4, body: "Outdated, but still true." },
      { path: "c.ts", line: null, originalLine: null, body: "On the file." },
    ] },
  }

  it("reads a review's summary and line comments by its node id, and writes them as Markdown", async () => {
    const { github, calls } = adapter([["api graphql", ok({ data: { node: review } })]])

    expect(await runOp(github, "readReview", { reviewId: "PRR_1" })).toEqual({
      state: "CHANGES_REQUESTED", author: "ann", url: review.url, body: review.body,
      comments: [
        { path: "flows/a.json", line: 12, body: "Drop this." },
        { path: "b.ts", line: 4, body: "Outdated, but still true." },
        { path: "c.ts", line: null, body: "On the file." },
      ],
      markdown: "Only the reviews should change model.\n\n**`flows/a.json` line 12:** Drop this.\n\n**`b.ts` line 4:** Outdated, but still true.\n\n**`c.ts`:** On the file.",
    })
    expect(calls.at(-1)!.args).toEqual(expect.arrayContaining(["api", "graphql", "-f", "id=PRR_1"]))
  })

  it("fails when there is no such review", async () => {
    const { github } = adapter([["api graphql", ok({ data: { node: null } })]])

    await expect(runOp(github, "readReview", { reviewId: "PRR_x" })).rejects.toThrow(/no review PRR_x/)
  })
})

describe("comment, react, requestReviewer, listPullRequests", () => {
  const listed = (comments: unknown[]): [string, Reply] => [`api --paginate --slurp repos/${REPO}/issues/12/comments?per_page=100`, ok([comments])]

  it("comments on a PR with the body as a raw field, marked with its key", async () => {
    const { github, calls } = adapter([listed([{ id: 3, body: "Done\n\n<!-- fl0:run1:node:1 -->", html_url: "https://x/3" }]), ["api --method POST", ok({ id: 9, html_url: "https://x/9" })]])

    expect(await runOp(github, "comment", { number: "12", body: "@file looks fine" })).toEqual({ id: 9, url: "https://x/9" })
    expect(calls.at(-1)!.args).toEqual(["api", "--method", "POST", `repos/${REPO}/issues/12/comments`, "-f", "body=@file looks fine\n\n<!-- fl0:run1:node:0 -->"])
  })

  it("returns the comment an earlier attempt with the same key posted, and posts nothing", async () => {
    const { github, calls } = adapter([listed([{ id: 9, body: "@file looks fine\n\n<!-- fl0:run1:node:0 -->", html_url: "https://x/9" }])])

    expect(await runOp(github, "comment", { number: "12", body: "@file looks fine" })).toEqual({ id: 9, url: "https://x/9" })
    expect(calls.some(c => c.args.includes("POST"))).toBe(false)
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
      { number: 1, title: "A", body: "Why", url: "u", headRefName: "h", baseRefName: "main", state: "OPEN", isDraft: true, author: { login: "ann" } },
    ])]])

    expect(await runOp(github, "listPullRequests", { label: "fl0" })).toEqual({
      pullRequests: [{ number: 1, title: "A", body: "Why", url: "u", head: "h", base: "main", state: "OPEN", draft: true, author: "ann" }],
    })
    expect(calls.at(-1)!.args).toContain("--label")
  })

  it("marks a pull request from a fork, whose branch only shares a name with one in the repo", async () => {
    const { github, calls } = adapter([["pr list", ok([
      { number: 2, title: "B", url: "u", headRefName: "fl0/proj-1", baseRefName: "main", state: "OPEN", isDraft: false, author: { login: "eve" }, isCrossRepository: true },
    ])]])

    expect((await runOp(github, "listPullRequests", {})).pullRequests).toMatchObject([{ number: 2, fork: true }])
    expect(calls.at(-1)!.args.join(" ")).toContain("isCrossRepository")
  })
})

describe("readPullRequest, mergePullRequest, permission", () => {
  const pr = (mergeable: boolean | null, extra: Record<string, unknown> = {}) => ({
    number: 7, title: "FL0-9 Do it", body: null, html_url: "https://x/pull/7", state: "open", merged: false, mergeable,
    user: { login: "fl0-app[bot]" }, head: { ref: "fl0/fl0-9", sha: "abc" }, base: { ref: "main" }, ...extra,
  })

  it("reads a PR, waiting while GitHub works out whether it merges", async () => {
    const { github, calls, sleeps } = adapter([["api repos/acme/widgets/pulls/7", [ok(pr(null)), ok(pr(null)), ok(pr(false))]]])

    expect(await runOp(github, "readPullRequest", { number: "7" })).toEqual({
      number: 7, title: "FL0-9 Do it", body: "", url: "https://x/pull/7", author: "fl0-app[bot]", open: true, merged: false,
      head: "fl0/fl0-9", headSha: "abc", base: "main", mergeable: "conflicting",
    })
    expect(calls.at(-1)!.args).toEqual(["api", `repos/${REPO}/pulls/7`])
    expect(sleeps).toEqual([3000, 3000])
  })

  it("says unknown when GitHub hasn't decided by the timeout", async () => {
    const { github } = adapter([["api repos/acme/widgets/pulls/7", ok(pr(null))]])

    expect((await runOp(github, "readPullRequest", { number: 7, timeoutSec: 9 })).mergeable).toBe("unknown")
  })

  it("points a PR at another base", async () => {
    const { github, calls } = adapter([
      ["api repos/acme/widgets/pulls/7", ok(pr(true, { base: { ref: "fl0/fl0-8" } }))],
      ["api --method PATCH", ok(pr(true))],
    ])

    expect(await runOp(github, "retargetPullRequest", { number: "7", base: "main" })).toEqual({ number: 7, base: "main", changed: true })
    expect(calls.at(-1)!.args).toEqual(["api", "--method", "PATCH", `repos/${REPO}/pulls/7`, "-f", "base=main"])
  })

  it("leaves a PR already on that base alone, as GitHub moves one itself when its base branch is deleted", async () => {
    const { github, calls } = adapter([["api repos/acme/widgets/pulls/7", ok(pr(true))]])

    expect(await runOp(github, "retargetPullRequest", { number: 7, base: "main" })).toEqual({ number: 7, base: "main", changed: false })
    expect(calls.some(c => c.args.includes("PATCH"))).toBe(false)
  })

  it("squash-merges by default, pinned to the sha it was given", async () => {
    const { github, calls } = adapter([["api --method PUT", ok({ sha: "m1", merged: true, message: "Pull Request successfully merged" })]])

    expect(await runOp(github, "mergePullRequest", { number: "7", sha: "abc1234", title: "FL0-9 Do it (#7)" })).toEqual({ sha: "m1", merged: true })
    expect(calls.at(-1)!.args).toEqual([
      "api", "--method", "PUT", `repos/${REPO}/pulls/7/merge`, "-f", "merge_method=squash", "-f", "sha=abc1234", "-f", "commit_title=FL0-9 Do it (#7)",
    ])
  })

  it("fails with GitHub's reason when the merge is refused", async () => {
    const { github } = adapter([["api --method PUT", fail("gh: Head branch was modified. Review and try the merge again. (HTTP 409)")]])

    await expect(runOp(github, "mergePullRequest", { number: 7, sha: "0ff1ce0" })).rejects.toThrow(/Head branch was modified/)
  })

  it("reads a user's permission on the repo, and none for a stranger", async () => {
    const { github, calls } = adapter([
      ["api repos/acme/widgets/collaborators/ann/permission", ok({ permission: "write" })],
      ["api repos/acme/widgets/collaborators/eve/permission", fail("gh: Not Found (HTTP 404)")],
    ])

    expect(await runOp(github, "permission", { user: "ann" })).toEqual({ user: "ann", permission: "write" })
    expect(await runOp(github, "permission", { user: "eve" })).toEqual({ user: "eve", permission: "none" })
    expect(calls.at(-2)!.args).toEqual(["api", `repos/${REPO}/collaborators/ann/permission`])
    expect(() => github.ops.permission!.input.parse({ user: "../../x" })).toThrow()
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

describe("publishImages", () => {
  const DEC = Date.UTC(2026, 11, 17, 10)
  const TAG = "api repos/acme/widgets/releases/tags/review-screenshots-2026-12"
  const CREATE = "api --method POST repos/acme/widgets/releases"
  const UPLOAD = "api --method POST https://uploads.github.com/repos/acme/widgets/releases/7/assets"
  const release = (assets: { name: string; browser_download_url: string }[] = []) =>
    ({ id: 7, upload_url: "https://uploads.github.com/repos/acme/widgets/releases/7/assets{?name,label}", assets })
  const download = (name: string) => `https://github.com/acme/widgets/releases/download/review-screenshots-2026-12/${name}`
  const imagesDir = () => {
    const d = mkdtempSync(join(tmpdir(), "fl0-shots-"))
    writeFileSync(join(d, "r1-save.png"), "png-two")
    writeFileSync(join(d, "r1-open.jpg"), "jpg-one")
    writeFileSync(join(d, "steps.mjs"), "not an image")

    return d
  }
  const bodyOf = (args: string[]) => JSON.parse(readFileSync(args[args.indexOf("--input") + 1]!, "utf8"))
  // Answers an upload with the asset GitHub makes, named as the call asked; the file's bytes are read while the call is in flight.
  const uploaded: { name: string; type: string; bytes: string }[] = []
  const upload = (args: string[]) => {
    const name = decodeURIComponent(new URL(args[3]!).searchParams.get("name")!)
    uploaded.push({ name, type: args[args.indexOf("-H") + 1]!, bytes: readFileSync(args[args.indexOf("--input") + 1]!, "utf8") })

    return ok({ name, browser_download_url: download(name) })
  }
  const publish = (github: ReturnType<typeof adapter>["github"], extra: Record<string, unknown> = {}) =>
    runOp(github, "publishImages", { dir: imagesDir(), folder: "pr/fl0/tst-1/run9", ...extra })
  beforeEach(() => void uploaded.splice(0))

  it("makes the month's pre-release when there isn't one, never marked latest, and uploads each image to it", async () => {
    const created: unknown[] = []
    const { github, calls } = adapter([
      [TAG, fail("gh: Not Found (HTTP 404)")],
      [CREATE, args => (created.push(bodyOf(args)), ok(release()))],
      [UPLOAD, upload],
    ], { now: () => DEC })

    const out = await publish(github)

    expect(created).toEqual([{ tag_name: "review-screenshots-2026-12", name: "Review screenshots 2026-12", prerelease: true, make_latest: "false" }])
    expect(uploaded).toEqual([
      { name: "pr-fl0-tst-1-run9-r1-open.jpg", type: "Content-Type: image/jpeg", bytes: "jpg-one" },
      { name: "pr-fl0-tst-1-run9-r1-save.png", type: "Content-Type: image/png", bytes: "png-two" },
    ])
    expect(out.images).toEqual([
      { name: "r1-open.jpg", url: download("pr-fl0-tst-1-run9-r1-open.jpg"), fresh: true },
      { name: "r1-save.png", url: download("pr-fl0-tst-1-run9-r1-save.png"), fresh: true },
    ])
    expect(out.uploaded).toBe(true)
    expect(calls.some(c => c.args.some(a => a.includes("git/")))).toBe(false)
  })

  it("uploads to the month's release when it exists, without making another", async () => {
    const { github, calls } = adapter([[TAG, ok(release())], [UPLOAD, upload]], { now: () => DEC })

    await publish(github)

    expect(calls.filter(c => c.args.join(" ").startsWith(CREATE))).toEqual([])
    expect(uploaded.map(u => u.name)).toEqual(["pr-fl0-tst-1-run9-r1-open.jpg", "pr-fl0-tst-1-run9-r1-save.png"])
  })

  it("uses the release another run made when both make it at once", async () => {
    const { github } = adapter([
      [TAG, [fail("gh: Not Found (HTTP 404)"), ok(release())]],
      [CREATE, fail("gh: Validation Failed (HTTP 422)", 1, JSON.stringify({ errors: [{ code: "already_exists", field: "tag_name" }] }))],
      [UPLOAD, upload],
    ], { now: () => DEC })

    const out = await publish(github)

    expect(out.uploaded).toBe(true)
    expect(uploaded).toHaveLength(2)
  })

  it("tries again, and once its tries are spent says the screenshots couldn't be uploaded rather than failing", async () => {
    const { github, sleeps } = adapter([[TAG, ok(release())], [UPLOAD, fail("gh: Server Error (HTTP 502)")]], { now: () => DEC })

    const out = await publish(github)

    expect(sleeps).toHaveLength(2)
    expect(out.uploaded).toBe(false)
    expect(out.images).toEqual([])
    expect(out.reason).toContain("HTTP 502")
  })

  it("calls an image fresh when this call uploaded it, even if a later try finished the job", async () => {
    const taken: { name: string; browser_download_url: string }[] = []
    let calls = 0
    const flaky = (args: string[]) => {
      if (++calls === 2) return fail("gh: Server Error (HTTP 502)")
      const reply = upload(args)
      taken.push(JSON.parse(reply.stdout))

      return reply
    }
    const { github } = adapter([[TAG, () => ok(release(taken))], [UPLOAD, flaky]], { now: () => DEC })

    expect((await publish(github)).images.map((i: { fresh: boolean }) => i.fresh)).toEqual([true, true])
  })

  it("keeps the images an earlier call uploaded, not fresh, rather than upload them twice", async () => {
    const first = release([{ name: "pr-fl0-tst-1-run9-r1-open.jpg", browser_download_url: download("pr-fl0-tst-1-run9-r1-open.jpg") }])
    const { github } = adapter([[TAG, ok(first)], [UPLOAD, upload]], { now: () => DEC })

    const out = await publish(github)

    expect(uploaded.map(u => u.name)).toEqual(["pr-fl0-tst-1-run9-r1-save.png"])
    expect(out.images.map((i: { url: string }) => i.url)).toEqual([download("pr-fl0-tst-1-run9-r1-open.jpg"), download("pr-fl0-tst-1-run9-r1-save.png")])
    expect(out.images.map((i: { fresh: boolean }) => i.fresh)).toEqual([false, true])
  })

  it("uploads nothing and makes no release when there are no images", async () => {
    const { github, calls } = adapter([], { now: () => DEC })
    const empty = mkdtempSync(join(tmpdir(), "fl0-shots-"))

    for (const dir of [empty, join(empty, "missing")]) {
      expect(await runOp(github, "publishImages", { dir, folder: "pr/x" })).toEqual({ images: [], uploaded: true })
    }
    expect(calls.filter(c => c.args[0] === "api")).toEqual([])
  })

  it("won't name a file outside its folder", () => {
    const { github } = adapter([])

    for (const folder of ["../up", "/abs", "pr/../x", "pr/./x"]) {
      expect(() => github.ops.publishImages!.input.parse({ dir: "d", folder })).toThrow()
    }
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
    expect(github.triggers["pr.opened"]!.config.parse({ drafts: "true", base: "main" })).toEqual({ drafts: true, base: "main" })
  })
})

describe("triggers", () => {
  // A fire that started a Run, which is what makes a sighting count as seen.
  const started = (_: unknown) => Promise.resolve()

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  // Starts a trigger, lets its first (priming) poll run, then one more poll a minute later.
  async function twoPolls(github: ReturnType<typeof createGithub>, name: string, config: Record<string, unknown>) {
    const fired: unknown[] = []
    const t = github.triggers[name]!
    const stop = t.watch(t.config.parse(config), p => started(fired.push(t.payload.parse(p))))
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

  it("issue.opened fires for new issues, not pull requests, and with a label only for those opened with it", async () => {
    const issue = (n: number, labels: string[] = [], pr = false) => ({
      number: n, title: `Issue ${n}`, html_url: `https://x/issues/${n}`, body: `b${n}`, user: { login: "ann" },
      labels: labels.map(name => ({ name })), ...(pr && { pull_request: {} }),
    })
    const polls = [
      ok([issue(1), issue(2)]),
      ok([issue(4, [], true), issue(3, ["fl0"]), issue(2, ["fl0"]), issue(1)]),
      ok([issue(4, [], true), issue(3, ["fl0"]), issue(2, ["fl0"]), issue(1)]),
    ]
    const { github } = adapter([["api repos/acme/widgets/issues?state=open", polls]])
    const { github: filtered } = adapter([["api repos/acme/widgets/issues?state=open", polls]])

    const { fired, afterPrime } = await twoPolls(github, "issue.opened", {})
    const labelled = await twoPolls(filtered, "issue.opened", { label: "fl0" })

    expect(afterPrime).toBe(0)
    expect(fired).toEqual([{ issue: { number: 3, title: "Issue 3", url: "https://x/issues/3", isPullRequest: false }, actor: "ann", body: "b3", labels: ["fl0"] }])
    expect(labelled.fired).toEqual([expect.objectContaining({ issue: expect.objectContaining({ number: 3 }) })])
  })

  const pull = (number: number, extra: Record<string, unknown> = {}) => ({
    number, url: `https://x/pull/${number}`, title: `PR ${number}`, body: `Why ${number}`, headRefName: `h${number}`, baseRefName: "main", headRefOid: `s${number}`,
    isDraft: false, state: "OPEN", author: { login: "ann" }, mergeCommit: null, mergedBy: null, ...extra,
  })

  it("pr.opened fires once for a new pull request, and for a draft only once it is ready unless drafts is true", async () => {
    const { github, calls } = adapter([["pr list", [
      ok([pull(1)]),
      ok([pull(1), pull(2), pull(3, { isDraft: true })]),
      ok([pull(1), pull(2), pull(3)]),
    ]]])

    const fired: unknown[] = []
    const t = github.triggers["pr.opened"]!
    const stop = t.watch(t.config.parse({ base: "main" }), p => started(fired.push(p)))
    await vi.advanceTimersByTimeAsync(120_000)
    stop()

    expect(fired).toEqual([
      { number: 2, url: "https://x/pull/2", title: "PR 2", body: "Why 2", head: "h2", base: "main", author: "ann", sha: "s2", draft: false },
      expect.objectContaining({ number: 3, draft: false }),
    ])
    expect(calls.at(-1)!.args).toEqual(expect.arrayContaining(["--state", "open", "--base", "main"]))
  })

  it("pr.opened with drafts fires for a new draft, and not again when it is marked ready", async () => {
    const { github } = adapter([["pr list", [ok([]), ok([pull(3, { isDraft: true })]), ok([pull(3)])]]])

    const fired: unknown[] = []
    const t = github.triggers["pr.opened"]!
    const stop = t.watch(t.config.parse({ drafts: "true" }), p => started(fired.push(p)))
    await vi.advanceTimersByTimeAsync(120_000)
    stop()

    expect(fired).toEqual([expect.objectContaining({ number: 3, draft: true })])
  })

  it("pr.merged fires once per newly merged pull request, with the merge commit", async () => {
    const merged = (n: number) => pull(n, { state: "MERGED", mergeCommit: { oid: `m${n}` }, mergedBy: { login: "bob" } })
    const { github } = adapter([["pr list", [ok([merged(1)]), ok([merged(2), merged(1)])]]])

    const { fired } = await twoPolls(github, "pr.merged", {})

    expect(fired).toEqual([{ number: 2, url: "https://x/pull/2", title: "PR 2", body: "Why 2", head: "h2", base: "main", author: "ann", sha: "m2", mergedBy: "bob" }])
  })

  it("pr.closed fires for a pull request closed without merging, not a merged one", async () => {
    const { github } = adapter([["pr list", [
      ok([pull(1, { state: "CLOSED" })]),
      ok([pull(3, { state: "MERGED" }), pull(2, { state: "CLOSED" }), pull(1, { state: "CLOSED" })]),
    ]]])

    const { fired } = await twoPolls(github, "pr.closed", {})

    expect(fired).toEqual([{ number: 2, url: "https://x/pull/2", title: "PR 2", body: "Why 2", head: "h2", base: "main", author: "ann", sha: "s2" }])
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
      reviews: reviews.map(r => ({ ...r, author: { login: "bob" }, body: "", submittedAt: "", commit: { oid: `c-${r.id}` } })),
    })
    const { github } = adapter([["pr list", [
      ok([pr([{ id: "r1", state: "COMMENTED" }])]),
      ok([pr([{ id: "r1", state: "COMMENTED" }, { id: "r2", state: "CHANGES_REQUESTED" }, { id: "r3", state: "COMMENTED" }])]),
    ]]])

    const { fired } = await twoPolls(github, "pr.review", { states: ["CHANGES_REQUESTED"] })

    expect(fired).toEqual([{ number: 8, url: "u", head: "h", reviewId: "r2", state: "CHANGES_REQUESTED", author: "bob", body: "", commit: "c-r2" }])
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

describe("as the GitHub App", () => {
  const useApp = (extra: Record<string, string> = {}) => {
    vi.stubEnv("FL0_GITHUB_APP_ID", "42")
    vi.stubEnv("FL0_GITHUB_APP_KEY", keyPath)
    for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v)
  }

  it("exchanges a JWT for an installation token and hands it to gh as GH_TOKEN", async () => {
    useApp()
    const api = stubApi(appRoutes({ repo: REPO }))
    const { github, calls } = adapter([["pr list", ok([])]], { fetch: api.fetch })

    await runOp(github, "listPullRequests", {})

    expect(api.calls.map(c => `${c.method} ${c.path}`)).toEqual([`GET /repos/${REPO}/installation`, "POST /app/installations/7/access_tokens"])
    expect(calls.map(c => c.env)).toEqual([{ GH_TOKEN: "ghs_one" }, { GH_TOKEN: "ghs_one" }])
  })

  it("gives gh a token for the op's own repo when it isn't the default one", async () => {
    useApp()
    const api = stubApi({
      ...appRoutes({ repo: REPO }),
      "GET /repos/other/repo/installation": () => ({ status: 200, body: { id: 8 } }),
      "POST /app/installations/8/access_tokens": () => ({ status: 201, body: { token: "ghs_other", expires_at: "2999-01-01T00:00:00Z" } }),
    })
    const { github, calls } = adapter([["pr list", ok([])]], { fetch: api.fetch })

    await runOp(github, "listPullRequests", { repo: "other/repo" })

    expect(calls.find(c => c.args[0] === "pr")!.env).toEqual({ GH_TOKEN: "ghs_other" })
  })

  it("wins over FL0_GITHUB_ACCOUNT", async () => {
    useApp({ FL0_GITHUB_ACCOUNT: "someone" })
    const api = stubApi(appRoutes({ repo: REPO }))
    const { github, calls } = adapter([["auth token", ok("personal-token\n")]], { fetch: api.fetch })

    await github.connect()

    expect(calls.some(c => c.args[0] === "auth")).toBe(false)
    expect(calls[0]!.env).toEqual({ GH_TOKEN: "ghs_one" })
  })

  it("uses FL0_GITHUB_ACCOUNT without an App, and gh's own login with neither", async () => {
    vi.stubEnv("FL0_GITHUB_ACCOUNT", "someone")
    const withAccount = adapter([["auth token", ok("personal-token\n")]])
    await withAccount.github.connect()
    expect(withAccount.calls.at(-1)!.env).toEqual({ GH_TOKEN: "personal-token" })

    vi.stubEnv("FL0_GITHUB_ACCOUNT", "")
    const neither = adapter([])
    await neither.github.connect()
    expect(neither.calls.at(-1)!.env).toEqual({})
  })

  it("fails to connect, naming FL0_GITHUB_APP_INSTALLATION, when it is set to another installation", async () => {
    useApp({ FL0_GITHUB_APP_INSTALLATION: "99" })
    const { github } = adapter([], { fetch: stubApi(appRoutes({ repo: REPO })).fetch })

    await expect(github.connect()).rejects.toThrow("github: FL0_GITHUB_APP_INSTALLATION is 99, which isn't an installation of the GitHub App 42")
  })

  it("fails to connect, naming FL0_GITHUB_APP_INSTALLATION, when it isn't an id", async () => {
    useApp({ FL0_GITHUB_APP_INSTALLATION: "7/../../app" })
    const api = stubApi(appRoutes({ repo: REPO }))
    const { github } = adapter([], { fetch: api.fetch })

    await expect(github.connect()).rejects.toThrow("github: FL0_GITHUB_APP_INSTALLATION is 7/../../app, which isn't an installation id")
    expect(api.calls).toEqual([])
  })

  it("fails to connect, naming the setting, when the App isn't installed on the repo", async () => {
    useApp()
    const { github } = adapter([], { fetch: stubApi({}).fetch })

    await expect(github.connect()).rejects.toThrow(`isn't installed on ${REPO}; install it or set FL0_GITHUB_APP_INSTALLATION`)
  })
})

describe("identity", () => {
  it("returns the App's bot user without pushing", async () => {
    vi.stubEnv("FL0_GITHUB_APP_ID", "42")
    vi.stubEnv("FL0_GITHUB_APP_KEY", keyPath)
    const gitCalls: string[][] = []
    const git: Git = async args => { gitCalls.push(args); return { exitCode: 0, stdout: "", stderr: "" } }
    const { github } = adapter([], { fetch: stubApi(appRoutes({ repo: REPO })).fetch, git })

    expect(await runOp(github, "identity", {})).toEqual({
      name: "fl0-bot[bot]", email: "9001+fl0-bot[bot]@users.noreply.github.com",
      author: "fl0-bot[bot] <9001+fl0-bot[bot]@users.noreply.github.com>",
    })
    expect(gitCalls).toEqual([])
  })

  it("needs the GitHub App, not FL0_GITHUB_ACCOUNT", async () => {
    vi.stubEnv("FL0_GITHUB_ACCOUNT", "someone")
    const { github } = adapter([["auth token", ok("personal-token\n")]])

    await expect(runOp(github, "identity", {})).rejects.toThrow("needs the GitHub App; set FL0_GITHUB_APP_ID and FL0_GITHUB_APP_KEY")
  })
})

describe("push", { timeout: 20_000 }, () => {
  const TOKEN = "ghs_one"
  const BASIC = Buffer.from(`x-access-token:${TOKEN}`).toString("base64")
  // Commits as the App the stub API answers for, as a Run's Nodes do; push refuses anyone else's.
  const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=fl0-bot[bot]", "-c", "user.email=9001+fl0-bot[bot]@users.noreply.github.com", ...args], { cwd, encoding: "utf8" })

  let dir: string
  let work: string
  let bare: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-push-"))
    work = join(dir, "work")
    bare = join(dir, "bare.git")
    sh(dir, "init", "-q", "--bare", bare)
    sh(dir, "init", "-q", work)
    sh(work, "commit", "-q", "--allow-empty", "-m", "first")
    vi.stubEnv("FL0_GITHUB_APP_ID", "42")
    vi.stubEnv("FL0_GITHUB_APP_KEY", keyPath)
    vi.stubEnv("FL0_GITHUB_APP_INSTALLATION", "7")
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  // Records each git call, then runs it for real with the GitHub URL swapped for the local bare repo, unless told to leave it.
  function recordingGit(fails = false, { swap = true, env: extra = {} as Record<string, string> } = {}) {
    const calls: { args: string[]; env: Record<string, string> }[] = []
    const git: Git = async (args, env, opts) => {
      // What a push would publish and replace is read before every push; those reads have their own tests.
      if (!["log", "ls-remote", "merge-base", "diff"].includes(args[2]!)) calls.push({ args, env })
      if (fails) return { exitCode: 128, stdout: "", stderr: `fatal: auth failed for ${TOKEN} (${BASIC})` }
      try {
        const out = execFileSync("git", args.map(a => swap && a.startsWith("https://github.com/") ? bare : a), { env: { ...process.env, ...env, ...extra }, stdio: "pipe" })
        // Like execaGit: text loses its final newline, base64 keeps every byte.
        const stdout = opts?.encoding === "base64" ? out.toString("base64") : out.toString("utf8").replace(/\r?\n$/, "")
        return { exitCode: 0, stdout, stderr: "" }
      } catch (err: any) {
        // Like execaGit, which keeps what a failed git printed: diff --check exits 2 with its findings on stdout.
        return { exitCode: err.status ?? 1, stdout: String(err.stdout ?? "").replace(/\r?\n$/, ""), stderr: String(err.stderr) }
      }
    }

    return { git, calls }
  }

  it("pushes the workspace as the App without the token reaching args, URLs or git config", async () => {
    const api = stubApi(appRoutes())
    const { git, calls } = recordingGit()
    const { github } = adapter([], { fetch: api.fetch, git })
    const remotes = sh(work, "remote", "-v")

    const out = await runOp(github, "push", { path: work, branch: "fl0/FL0-85" })

    expect(out).toEqual({ branch: "fl0/FL0-85", sha: sh(work, "rev-parse", "HEAD").trim(), signCommits: "off", identity: {
      name: "fl0-bot[bot]", email: "9001+fl0-bot[bot]@users.noreply.github.com",
      author: "fl0-bot[bot] <9001+fl0-bot[bot]@users.noreply.github.com>",
    } })
    expect(JSON.stringify(out)).not.toContain(TOKEN)
    expect(sh(bare, "rev-parse", "refs/heads/fl0/FL0-85").trim()).toBe(sh(work, "rev-parse", "HEAD").trim())

    const args = calls.flatMap(c => c.args)
    expect(args.join(" ")).not.toContain(TOKEN)
    expect(args.join(" ")).not.toContain(BASIC)
    expect(args).toContain(`https://github.com/${REPO}.git`)
    expect(args.filter(a => a.includes("github.com")).every(a => !a.includes("@"))).toBe(true)
    expect(Object.values(calls.find(c => c.args[2] === "push")!.env).join(" ")).toContain(BASIC)

    const config = sh(work, "config", "--list", "--show-origin")
    expect(config).not.toContain(TOKEN)
    expect(config).not.toContain(BASIC)
    expect(config).not.toContain("extraheader")
    expect(sh(work, "remote", "-v")).toBe(remotes)
  })

  it("records the branch as pushed on every remote for the same repo, as git push <remote> would", async () => {
    sh(work, "remote", "add", "origin", `git@github.com:${REPO}.git`)
    sh(work, "remote", "add", "my.fork", `https://github.com/${REPO}`)
    sh(work, "remote", "add", "other", "https://github.com/acme/other.git")
    const { git } = recordingGit()
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git })

    await runOp(github, "push", { path: work, branch: "fl0/FL0-98" })

    const head = sh(work, "rev-parse", "HEAD").trim()
    expect(sh(work, "rev-parse", "refs/remotes/origin/fl0/FL0-98").trim()).toBe(head)
    expect(sh(work, "rev-parse", "refs/remotes/my.fork/fl0/FL0-98").trim()).toBe(head)
    expect(sh(work, "for-each-ref", "refs/remotes/other")).toBe("")
    expect(sh(work, "config", "--list")).not.toContain(TOKEN)
  })

  it("records nothing when the push fails", async () => {
    sh(work, "remote", "add", "origin", `git@github.com:${REPO}.git`)
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git: recordingGit(true).git })

    await expect(runOp(github, "push", { path: work, branch: "a" })).rejects.toThrow()
    expect(sh(work, "for-each-ref", "refs/remotes")).toBe("")
  })

  it("looks the identity up only once", async () => {
    const api = stubApi(appRoutes())
    const { github } = adapter([], { fetch: api.fetch, git: recordingGit().git })

    await runOp(github, "push", { path: work, branch: "a" })
    await runOp(github, "push", { path: work, branch: "b" })

    expect(api.calls.filter(c => c.path === "/app" || c.path.startsWith("/users/"))).toHaveLength(2)
  })

  it("hides the token in a failed push's error", async () => {
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git: recordingGit(true).git })

    const err = await runOp(github, "push", { path: work, branch: "a" }).catch((e: Error) => e)

    expect(String(err)).toMatch(/auth failed for \*\*\* \(\*\*\*\)/)
    expect(String(err)).not.toContain(TOKEN)
    expect(String(err)).not.toContain(BASIC)
  })

  it("still pushes to GitHub over https when the workspace's git config rewrites the URL", async () => {
    // A person's insteadOf rules would send the push over their own SSH login, here a local bare repo.
    const theirs = join(dir, "theirs", `${REPO}.git`)
    sh(dir, "init", "-q", "--bare", theirs)
    sh(work, "config", `url.${join(dir, "theirs")}/.insteadOf`, "https://github.com/")
    sh(work, "config", `url.${join(dir, "theirs")}/.pushInsteadOf`, "https://github.com/")
    // Only file transport is allowed, so a push that really goes to https://github.com fails fast without the network.
    const { git } = recordingGit(false, { swap: false, env: { GIT_ALLOW_PROTOCOL: "file" } })
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git })

    const err = await runOp(github, "push", { path: work, branch: "a" }).catch((e: Error) => e)

    expect(String(err)).toMatch(/transport 'https' not allowed/)
    expect(sh(theirs, "for-each-ref")).toBe("")
  })

  it("with force, replaces a branch the remote already has", async () => {
    sh(work, "push", "-q", bare, "HEAD:refs/heads/a")
    sh(work, "commit", "-q", "--amend", "--allow-empty", "-m", "amended")
    const { git, calls } = recordingGit()
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git })

    await runOp(github, "push", { path: work, branch: "a", force: "true" })

    expect(sh(bare, "rev-parse", "refs/heads/a").trim()).toBe(sh(work, "rev-parse", "HEAD").trim())
    expect(calls.flatMap(c => c.args).join(" ")).not.toContain(TOKEN)
  })

  it("won't write to main or master, with or without force, and never calls git", async () => {
    const { git, calls } = recordingGit()
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git })

    for (const branch of ["main", "master", "refs/heads/main"]) {
      for (const force of ["false", "true"]) {
        await expect(runOp(github, "push", { path: work, branch, force })).rejects.toThrow(`github: push won't write to ${branch.replace("refs/heads/", "")}`)
      }
    }
    expect(calls).toEqual([])
  })

  it("won't write to the repo's default branch", async () => {
    const { git, calls } = recordingGit()
    const stub = stubGh([["repo view", ok({ nameWithOwner: REPO, defaultBranchRef: { name: "trunk" } })]])
    const github = createGithub({ repo: REPO, gh: stub.gh, fetch: stubApi(appRoutes()).fetch, git })

    for (const force of ["false", "true"]) {
      await expect(runOp(github, "push", { path: work, branch: "trunk", force })).rejects.toThrow("github: push won't write to trunk, the default branch of acme/widgets")
    }
    expect(calls).toEqual([])
  })

  it("won't push when it can't tell the repo's default branch", async () => {
    const { git, calls } = recordingGit()
    const stub = stubGh([["repo view", ok({ nameWithOwner: REPO, defaultBranchRef: null })]])
    const github = createGithub({ repo: REPO, gh: stub.gh, fetch: stubApi(appRoutes()).fetch, git })

    await expect(runOp(github, "push", { path: work, branch: "a" })).rejects.toThrow("github: push can't tell the default branch of acme/widgets, so it won't push")
    expect(calls).toEqual([])
  })

  it("refuses a branch written as a refspec", async () => {
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git: recordingGit().git })

    for (const branch of ["a:refs/heads/main", "+main", "-f", "a b", ""]) {
      await expect(runOp(github, "push", { path: work, branch })).rejects.toThrow()
    }
  })

  it("with force, leases the sha the remote has for exactly that branch", async () => {
    // ls-remote also lists refs/heads/a/refs/heads/b for the pattern refs/heads/b, and sorts it first.
    sh(work, "push", "-q", bare, "HEAD:refs/heads/a/refs/heads/b")
    sh(work, "commit", "-q", "--allow-empty", "-m", "second")
    sh(work, "push", "-q", bare, "HEAD:refs/heads/b")
    const remote = sh(bare, "rev-parse", "refs/heads/b").trim()
    sh(work, "commit", "-q", "--amend", "--allow-empty", "-m", "amended")
    const { git, calls } = recordingGit()
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git })

    await runOp(github, "push", { path: work, branch: "b", force: true })

    expect(calls.find(c => c.args[2] === "push")!.args).toContain(`--force-with-lease=refs/heads/b:${remote}`)
    expect(sh(bare, "rev-parse", "refs/heads/b").trim()).toBe(sh(work, "rev-parse", "HEAD").trim())
  })

  it("with force, leases that a branch the remote lacks still doesn't exist", async () => {
    const { git, calls } = recordingGit()
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git })

    await runOp(github, "push", { path: work, branch: "new", force: true })

    expect(calls.find(c => c.args[2] === "push")!.args).toContain("--force-with-lease=refs/heads/new:")
  })

  it("without force, never leases or forces", async () => {
    const { git, calls } = recordingGit()
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git })

    await runOp(github, "push", { path: work, branch: "a" })

    expect(calls.map(c => c.args[2])).toEqual(["config", "push", "rev-parse"])
    expect(calls.find(c => c.args[2] === "push")!.args.some(a => a.startsWith("--force") || a.startsWith("+"))).toBe(false)
  })

  describe("what it won't publish", () => {
    const someone = (...args: string[]) => execFileSync("git", ["-c", "user.name=Sam Person", "-c", "user.email=sam@example.invalid", ...args], { cwd: work, encoding: "utf8" })
    const push = () => runOp(adapter([], { fetch: stubApi(appRoutes()).fetch, git: recordingGit().git }).github, "push", { path: work, branch: "a" })
    const pushed = () => execFileSync("git", ["for-each-ref", "refs/heads"], { cwd: bare, encoding: "utf8" })

    it("is a commit whose committer isn't the App, as a rebase run with the machine's git config leaves", async () => {
      sh(work, "commit", "-q", "--allow-empty", "-m", "work")
      someone("commit", "-q", "--amend", "--allow-empty", "--no-edit")
      expect(sh(work, "log", "-1", "--format=%an|%cn").trim()).toBe("fl0-bot[bot]|Sam Person")

      const err = await push().catch((e: Error) => e)

      expect((err as Error).message).toMatch(/github: push won't publish [0-9a-f]+ "work": its committer is Sam Person, not fl0-bot\[bot\]/)
      // A person's email is never repeated, in the Run's log either.
      expect((err as Error).message).not.toContain("sam@example.invalid")
      expect(pushed()).toBe("")
    })

    it("is a commit whose author isn't the App", async () => {
      someone("commit", "-q", "--allow-empty", "-m", "squashed")
      sh(work, "commit", "-q", "--amend", "--allow-empty", "--no-edit")
      expect(sh(work, "log", "-1", "--format=%an|%cn").trim()).toBe("Sam Person|fl0-bot[bot]")

      await expect(push()).rejects.toThrow(/its author is Sam Person, not fl0-bot\[bot\]/)
      expect(pushed()).toBe("")
    })

    it("is not a person's commit this repo already has on GitHub, such as main merged into the branch", async () => {
      sh(work, "remote", "add", "origin", "https://github.com/acme/widgets.git")
      sh(work, "checkout", "-q", "-b", "trunk")
      someone("commit", "-q", "--allow-empty", "-m", "a person's merged PR")
      sh(work, "update-ref", "refs/remotes/origin/trunk", "trunk")
      sh(work, "checkout", "-q", "-")
      sh(work, "merge", "-q", "--no-ff", "--no-edit", "trunk")

      await push()

      expect(sh(bare, "rev-parse", "refs/heads/a").trim()).toBe(sh(work, "rev-parse", "HEAD").trim())
    })

    it("is a person's commit only another repo's remote has: that isn't on this repo yet", async () => {
      sh(work, "remote", "add", "elsewhere", "https://github.com/someone/fork.git")
      someone("commit", "-q", "--allow-empty", "-m", "from a fork")
      sh(work, "update-ref", "refs/remotes/elsewhere/topic", "HEAD")

      await expect(push()).rejects.toThrow(/its author is Sam Person/)
      expect(pushed()).toBe("")
    })

    it("is an image moved into screenshots/, or added there by a merge", async () => {
      writeFileSync(join(work, "home.png"), "png")
      sh(work, "add", "-f", "home.png")
      sh(work, "commit", "-q", "-m", "an image")
      sh(work, "remote", "add", "origin", "https://github.com/acme/widgets.git")
      sh(work, "update-ref", "refs/remotes/origin/trunk", "HEAD")
      mkdirSync(join(work, "screenshots"))
      sh(work, "mv", "-f", "home.png", "screenshots/home.png")
      sh(work, "commit", "-q", "-m", "moved")

      await expect(push()).rejects.toThrow("github: push won't publish screenshots/home.png")

      sh(work, "reset", "-q", "--hard", "HEAD~1")
      sh(work, "branch", "side")
      sh(work, "commit", "-q", "--allow-empty", "-m", "ours")
      sh(work, "checkout", "-q", "side")
      sh(work, "commit", "-q", "--allow-empty", "-m", "theirs")
      sh(work, "checkout", "-q", "-")
      sh(work, "merge", "-q", "--no-ff", "--no-commit", "side")
      mkdirSync(join(work, "screenshots"), { recursive: true })
      writeFileSync(join(work, "screenshots", "merge.png"), "png")
      sh(work, "add", "-f", "screenshots")
      sh(work, "commit", "-q", "-m", "merged")

      await expect(push()).rejects.toThrow("github: push won't publish screenshots/merge.png")
    })

    it("is an image added under screenshots/: those go on the PR", async () => {
      mkdirSync(join(work, "screenshots"))
      writeFileSync(join(work, "screenshots", "home.png"), "png")
      sh(work, "add", "-f", "screenshots")
      sh(work, "commit", "-q", "-m", "work")

      await expect(push()).rejects.toThrow("github: push won't publish screenshots/home.png: screenshots go on the pull request through publishImages, not into the repo")
      expect(pushed()).toBe("")
    })

    it("is a rewritten branch: it says so itself, before git is asked to push", async () => {
      sh(work, "commit", "-q", "--allow-empty", "-m", "work")
      sh(work, "push", "-q", bare, "HEAD:refs/heads/a")
      const remote = sh(bare, "rev-parse", "refs/heads/a").trim()
      // As a squash or a rebase onto a moved main leaves it.
      sh(work, "commit", "-q", "--amend", "--allow-empty", "-m", "squashed")
      const { git, calls } = recordingGit()

      const err = await runOp(adapter([], { fetch: stubApi(appRoutes()).fetch, git }).github, "push", { path: work, branch: "a" }).catch((e: Error) => e)

      expect((err as Error).message).toBe(`github: push won't replace a: HEAD doesn't contain ${remote.slice(0, 7)}, its head on GitHub, so the branch was rewritten (a rebase, squash or amend) or is behind. Bring commits in with git merge; only \`force\` replaces a branch`)
      expect(calls.some(c => c.args[2] === "push")).toBe(false)
      expect(sh(bare, "rev-parse", "refs/heads/a").trim()).toBe(remote)
    })

    it("is not an image in a screenshots/ folder of the repo's own, such as docs/screenshots/", async () => {
      mkdirSync(join(work, "docs", "screenshots"), { recursive: true })
      writeFileSync(join(work, "docs", "screenshots", "home.png"), "png")
      sh(work, "add", "-f", "docs")
      sh(work, "commit", "-q", "-m", "work")

      await push()

      expect(sh(bare, "rev-parse", "refs/heads/a").trim()).toBe(sh(work, "rev-parse", "HEAD").trim())
    })

    it("is a merge concluded with its conflict markers still in, as `git add -A` leaves one nobody resolved", async () => {
      writeFileSync(join(work, "a.txt"), "one\n")
      sh(work, "add", "a.txt")
      sh(work, "commit", "-q", "-m", "a")
      sh(work, "push", "-q", bare, "HEAD:refs/heads/a")
      sh(work, "branch", "trunk")
      writeFileSync(join(work, "a.txt"), "ours\n")
      sh(work, "commit", "-q", "-am", "ours")
      sh(work, "checkout", "-q", "trunk")
      writeFileSync(join(work, "a.txt"), "theirs\n")
      sh(work, "commit", "-q", "-am", "theirs")
      sh(work, "checkout", "-q", "-")
      expect(() => sh(work, "merge", "-q", "--no-edit", "trunk")).toThrow()
      // The Flow's commit step, with a.txt untouched by the build.
      sh(work, "add", "-A")
      sh(work, "commit", "-q", "-m", "work")
      const remote = sh(bare, "rev-parse", "refs/heads/a").trim()

      await expect(push()).rejects.toThrow("github: push won't publish a.txt: line 1 is a conflict marker left by a merge nobody resolved")
      expect(sh(bare, "rev-parse", "refs/heads/a").trim()).toBe(remote)
    })

    // Git takes any added line of seven `=` for a marker, so main bringing one in must not stop every rework push after it.
    it("is not a marker-like line the base brought in, such as a heading's underline merged in cleanly", async () => {
      sh(work, "remote", "add", "origin", "https://github.com/acme/widgets.git")
      sh(work, "commit", "-q", "--allow-empty", "-m", "work")
      sh(work, "push", "-q", bare, "HEAD:refs/heads/a")
      sh(work, "checkout", "-q", "-b", "trunk")
      writeFileSync(join(work, "notes.md"), "Install\n=======\n")
      sh(work, "add", "notes.md")
      sh(work, "commit", "-q", "-m", "docs on main")
      sh(work, "update-ref", "refs/remotes/origin/trunk", "trunk")
      sh(work, "checkout", "-q", "-")
      sh(work, "merge", "-q", "--no-ff", "--no-edit", "trunk")

      await push()

      expect(sh(bare, "rev-parse", "refs/heads/a").trim()).toBe(sh(work, "rev-parse", "HEAD").trim())
    })

    it("is a merge concluded with its conflict markers still in, with commits signed through the API too", async () => {
      writeFileSync(join(work, "a.txt"), "one\n")
      sh(work, "add", "a.txt")
      sh(work, "commit", "-q", "-m", "a")
      sh(work, "branch", "trunk")
      writeFileSync(join(work, "a.txt"), "ours\n")
      sh(work, "commit", "-q", "-am", "ours")
      sh(work, "checkout", "-q", "trunk")
      writeFileSync(join(work, "a.txt"), "theirs\n")
      sh(work, "commit", "-q", "-am", "theirs")
      sh(work, "checkout", "-q", "-")
      expect(() => sh(work, "merge", "-q", "--no-edit", "trunk")).toThrow()
      sh(work, "add", "-A")
      sh(work, "commit", "-q", "-m", "work")
      const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git: recordingGit().git, signCommits: "github" })

      await expect(runOp(github, "push", { path: work, branch: "a" })).rejects.toThrow("github: push won't publish a.txt: line 1 is a conflict marker")
    })

    it("is an image under screenshots/ with commits signed through the API either", async () => {
      mkdirSync(join(work, "screenshots"))
      writeFileSync(join(work, "screenshots", "home.png"), "png")
      sh(work, "add", "-f", "screenshots")
      sh(work, "commit", "-q", "-m", "work")
      const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git: recordingGit().git, signCommits: "github" })

      await expect(runOp(github, "push", { path: work, branch: "a" })).rejects.toThrow("github: push won't publish screenshots/home.png")
    })
  })

  it("skips the workspace's pre-push hook, which would run with the token in its env", async () => {
    const marker = join(dir, "hook-ran")
    writeFileSync(join(work, ".git", "hooks", "pre-push"), `#!/bin/sh\nenv > ${marker}\n`)
    chmodSync(join(work, ".git", "hooks", "pre-push"), 0o755)
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, git: recordingGit().git })

    await runOp(github, "push", { path: work, branch: "a" })

    expect(existsSync(marker)).toBe(false)
  })

  it("pushes another repo with that repo's token, not the default repo's", async () => {
    const api = stubApi({
      ...appRoutes({ repo: REPO }),
      "GET /repos/other/repo/installation": () => ({ status: 200, body: { id: 8 } }),
      "POST /app/installations/8/access_tokens": () => ({ status: 201, body: { token: "ghs_other", expires_at: "2999-01-01T00:00:00Z" } }),
    })
    vi.stubEnv("FL0_GITHUB_APP_INSTALLATION", "")
    const { git, calls: gitCalls } = recordingGit()
    const { github, calls } = adapter([], { fetch: api.fetch, git })

    await runOp(github, "push", { repo: "other/repo", path: work, branch: "a" })

    expect(calls.find(c => c.args.join(" ").startsWith("repo view other/repo"))!.env).toEqual({ GH_TOKEN: "ghs_other" })
    expect(Object.values(gitCalls.find(c => c.args[2] === "push")!.env)).toContain(`AUTHORIZATION: basic ${Buffer.from("x-access-token:ghs_other").toString("base64")}`)
    expect(gitCalls.find(c => c.args[2] === "push")!.args).toContain("https://github.com/other/repo.git")
  })

  it("with signCommits off, pushes with git and makes no API commits", async () => {
    const { git, calls } = recordingGit()
    const { github, calls: ghCalls } = adapter([], { fetch: stubApi(appRoutes()).fetch, git, signCommits: "off" })

    const out = await runOp(github, "push", { path: work, branch: "a" })

    expect(out.signCommits).toBe("off")
    expect(calls.find(c => c.args[2] === "push")!.args.slice(2, 4)).toEqual(["push", "--no-verify"])
    expect(ghCalls.some(c => c.args.some(a => a.includes("git/blobs")))).toBe(false)
    expect(sh(bare, "rev-parse", "refs/heads/a").trim()).toBe(sh(work, "rev-parse", "HEAD").trim())
  })

  describe("with signCommits github", () => {
    const API = `repos/${REPO}`
    const bodyOf = (args: string[]) => JSON.parse(readFileSync(args[args.indexOf("--input") + 1]!, "utf8"))
    const commit = (...args: string[]) => sh(work, "commit", "-q", ...args)
    let base: string
    let local: string[]

    // A base GitHub has, then two local commits: one adds a file, the next deletes one.
    beforeEach(() => {
      sh(work, "remote", "add", "origin", `https://github.com/${REPO}.git`)
      writeFileSync(join(work, "old.txt"), "old\n")
      sh(work, "add", "old.txt")
      commit("-m", "base")
      base = sh(work, "rev-parse", "HEAD").trim()
      sh(work, "update-ref", "refs/remotes/origin/main", base)
      writeFileSync(join(work, "a.txt"), "hello\n")
      sh(work, "add", "a.txt")
      commit("-m", "add a", "-m", "with a body")
      sh(work, "rm", "-q", "old.txt")
      commit("-m", "drop old")
      local = sh(work, "rev-list", "--reverse", `${base}..HEAD`).trim().split("\n")
    })

    // Stands in for GitHub's git API: each commit it makes is a real one with the local tree, made by "GitHub", so the worktree can point at it.
    function gitApi(remote: string | undefined, refReply?: Reply) {
      const bodies: { blobs: any[]; trees: any[]; commits: any[]; refs: any[] } = { blobs: [], trees: [], commits: [], refs: [] }
      const record = (kind: keyof typeof bodies, reply: (body: any) => unknown) => (args: string[]) => {
        const body = bodyOf(args)
        bodies[kind].push(body)

        return ok(reply(body))
      }
      const trees = local.map(c => sh(work, "rev-parse", `${c}^{tree}`).trim())
      const made: string[] = []
      const routes: [string, Reply | Reply[]][] = [
        [`api ${API}/git/ref/heads/b`, remote ? ok({ object: { sha: remote } }) : fail("gh: Not Found (HTTP 404)")],
        [`api ${API}/git/commits/${base}`, ok({ sha: base, tree: { sha: sh(work, "rev-parse", `${base}^{tree}`).trim() } })],
        [`api --method POST ${API}/git/blobs`, record("blobs", () => ({ sha: "blob1" }))],
        [`api --method POST ${API}/git/trees`, trees.map(sha => record("trees", () => ({ sha })))],
        [`api --method POST ${API}/git/commits`, record("commits", body => {
          const sha = execFileSync("git", ["commit-tree", body.tree, ...body.parents.flatMap((p: string) => ["-p", p]), "-m", body.message], {
            cwd: work, encoding: "utf8",
            env: { ...process.env, GIT_AUTHOR_NAME: body.author.name, GIT_AUTHOR_EMAIL: body.author.email, GIT_COMMITTER_NAME: "GitHub", GIT_COMMITTER_EMAIL: "noreply@github.com" },
          }).trim()
          made.push(sha)

          return { sha, tree: { sha: body.tree } }
        })],
        [`api --method PATCH ${API}/git/refs/heads/b`, refReply ?? record("refs", () => ({}))],
        [`api --method POST ${API}/git/refs`, record("refs", () => ({}))],
      ]

      return { routes, bodies, made }
    }

    it("makes each new commit through the API, unsigned locally and without a committer, and moves the worktree onto them", async () => {
      const api = gitApi(undefined)
      const { git, calls } = recordingGit()
      const { github, calls: ghCalls } = adapter(api.routes, { fetch: stubApi(appRoutes()).fetch, git, signCommits: "github" })

      const out = await runOp(github, "push", { path: work, branch: "b" })

      expect(out).toMatchObject({ signCommits: "github", sha: api.made[1] })
      expect(api.bodies.blobs).toEqual([{ content: Buffer.from("hello\n").toString("base64"), encoding: "base64" }])
      expect(api.bodies.trees).toHaveLength(2)
      expect(api.bodies.trees[0]).toEqual({ base_tree: sh(work, "rev-parse", `${base}^{tree}`).trim(), tree: [{ path: "a.txt", mode: "100644", type: "blob", sha: "blob1" }] })
      expect(api.bodies.trees[1].tree).toEqual([{ path: "old.txt", mode: "100644", type: "blob", sha: null }])
      expect(api.bodies.commits.map(c => c.message)).toEqual(["add a\n\nwith a body\n", "drop old\n"])
      for (const c of api.bodies.commits) {
        expect(c.author.name).toBe("fl0-bot[bot]")
        expect(c.author.date).toMatch(/^\d{4}-\d\d-\d\dT/)
        expect(c).not.toHaveProperty("committer")
      }
      expect(api.bodies.commits[0].parents).toEqual([base])
      expect(api.bodies.commits[1].parents).toEqual([api.made[0]])
      expect(api.bodies.refs).toEqual([{ ref: "refs/heads/b", sha: api.made[1] }])
      const order = ghCalls.map(c => c.args.join(" ")).filter(l => l.includes("--method"))
      expect(order.at(-1)).toContain(`POST ${API}/git/refs`)
      expect(calls.some(c => c.args.includes("push"))).toBe(false)

      expect(sh(work, "rev-parse", "HEAD").trim()).toBe(api.made[1])
      expect(sh(work, "rev-parse", "refs/remotes/origin/b").trim()).toBe(api.made[1])
      expect(sh(work, "status", "--porcelain")).toBe("")
      expect(sh(work, "log", "-1", "--format=%cn")).toBe("GitHub\n")
    })

    it("without force, moves an existing branch only as a fast-forward", async () => {
      const api = gitApi(base)
      const { github } = adapter(api.routes, { fetch: stubApi(appRoutes()).fetch, git: recordingGit().git, signCommits: "github" })

      await runOp(github, "push", { path: work, branch: "b" })

      expect(api.bodies.refs).toEqual([{ sha: api.made[1], force: false }])
    })

    it("fails as git push would when GitHub refuses a non-fast-forward", async () => {
      const api = gitApi(base, fail("gh: Update is not a fast forward (HTTP 422)"))
      const { github } = adapter(api.routes, { fetch: stubApi(appRoutes()).fetch, git: recordingGit().git, signCommits: "github" })

      await expect(runOp(github, "push", { path: work, branch: "b" })).rejects.toThrow(/github: push to acme\/widgets b failed: .*fast forward/)
      expect(sh(work, "rev-parse", "HEAD").trim()).toBe(local[1])
    })

    it("with force, forces the branch to the new head", async () => {
      const api = gitApi(base)
      const { github } = adapter(api.routes, { fetch: stubApi(appRoutes()).fetch, git: recordingGit().git, signCommits: "github" })

      await runOp(github, "push", { path: work, branch: "b", force: true })

      expect(api.bodies.refs).toEqual([{ sha: api.made[1], force: true }])
    })

    it("with force, fails without moving the branch when someone else moved it during the push, as a lease does", async () => {
      const api = gitApi(base)
      const moved = "f".repeat(40)
      const ref: [string, Reply[]] = [`api ${API}/git/ref/heads/b`, [ok({ object: { sha: base } }), ok({ object: { sha: moved } })]]
      const { github } = adapter([ref, ...api.routes], { fetch: stubApi(appRoutes()).fetch, git: recordingGit().git, signCommits: "github" })

      await expect(runOp(github, "push", { path: work, branch: "b", force: true })).rejects.toThrow(`github: push to ${REPO} b failed: the branch moved to ${moved} while push ran`)
      expect(api.bodies.refs).toEqual([])
      expect(sh(work, "rev-parse", "HEAD").trim()).toBe(local[1])
    })

    it("reads the mode from FL0_GITHUB_SIGN_COMMITS", async () => {
      vi.stubEnv("FL0_GITHUB_SIGN_COMMITS", "github")
      const api = gitApi(undefined)
      const { github } = adapter(api.routes, { fetch: stubApi(appRoutes()).fetch, git: recordingGit().git })

      expect((await runOp(github, "push", { path: work, branch: "b" })).signCommits).toBe("github")
      expect(api.bodies.commits).toHaveLength(2)
    })

    it("uses the mode when push names the repo, before anything has connected", async () => {
      vi.stubEnv("FL0_GITHUB_SIGN_COMMITS", "github")
      const api = gitApi(undefined)
      const { git, calls } = recordingGit()
      const { github } = adapter(api.routes, { fetch: stubApi(appRoutes()).fetch, git })

      expect((await runOp(github, "push", { repo: REPO, path: work, branch: "b" })).signCommits).toBe("github")
      expect(api.bodies.commits).toHaveLength(2)
      expect(calls.some(c => c.args.includes("push"))).toBe(false)
    })

    it("refuses an unknown mode at push, even when push names the repo", async () => {
      vi.stubEnv("FL0_GITHUB_SIGN_COMMITS", "gpg")
      const { git, calls } = recordingGit()
      const { github } = adapter(gitApi(undefined).routes, { fetch: stubApi(appRoutes()).fetch, git })

      await expect(runOp(github, "push", { repo: REPO, path: work, branch: "b" })).rejects.toThrow("github: FL0_GITHUB_SIGN_COMMITS is gpg; use off or github")
      expect(calls.some(c => c.args.includes("push"))).toBe(false)
    })
  })

  it("needs the App", async () => {
    vi.stubEnv("FL0_GITHUB_APP_ID", "")
    vi.stubEnv("FL0_GITHUB_APP_KEY", "")
    const { github } = adapter([], { git: recordingGit().git })

    await expect(runOp(github, "push", { path: work, branch: "a" }))
      .rejects.toThrow("github: push needs the GitHub App; set FL0_GITHUB_APP_ID and FL0_GITHUB_APP_KEY")
  })

  describe("over http, with real git and the person's own git config", () => {
    const requests: IncomingHttpHeaders[] = []
    const rawAuth: number[] = []
    // Answers like GitHub to a request it won't accept, so git asks its helpers for credentials.
    const server = createServer((req, res) => {
      requests.push(req.headers)
      rawAuth.push(req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i]!.toLowerCase() === "authorization").length)
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="GitHub"' }).end()
    })
    let base: string
    // The server waits on git's connections, which outlast the 10s hook default when the whole repo tests at once.
    const HOOK_TIMEOUT = 30_000

    beforeEach(async () => {
      requests.length = 0
      rawAuth.length = 0
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    }, HOOK_TIMEOUT)
    afterEach(() => new Promise<void>(resolve => server.close(() => resolve())), HOOK_TIMEOUT)

    it("sends only the App's AUTHORIZATION, whatever extraheaders and credential helpers the person has set", async () => {
      const home = join(dir, "home")
      const helperRan = join(dir, "helper-ran")
      const askpassRan = join(dir, "askpass-ran")
      mkdirSync(home)
      const helper = (name: string) => `"!f() { touch ${helperRan}; echo username=${name}; echo password=their-password; }; f"`
      writeFileSync(join(home, ".gitconfig"), [
        "[http]", "\textraheader = X-Theirs: global", "\textraheader = AUTHORIZATION: basic their-global-token",
        `[http "${base}/"]`, "\textraheader = AUTHORIZATION: basic their-host-token",
        `[http "${base}/${REPO}.git"]`, "\textraheader = X-Theirs: exact-url",
        "[credential]", `\thelper = ${helper("generic")}`,
        `[credential "${base}"]`, `\thelper = ${helper("for-host")}`,
        "[core]", `\taskPass = ${join(dir, "askpass")}`, "",
      ].join("\n"))
      writeFileSync(join(dir, "askpass"), `#!/bin/sh\ntouch ${askpassRan}\necho their-password\n`)
      chmodSync(join(dir, "askpass"), 0o755)
      sh(work, "config", "http.extraheader", "X-Theirs: local")
      vi.stubEnv("HOME", home)
      // The shared test config points git's global config at /dev/null, so point it back at this person's.
      vi.stubEnv("GIT_CONFIG_GLOBAL", join(home, ".gitconfig"))
      vi.stubEnv("XDG_CONFIG_HOME", home)
      vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1")
      vi.stubEnv("SSH_ASKPASS", join(dir, "askpass"))
      // As if fl0 itself ran under `git -c`, whose settings git reads after GIT_CONFIG_COUNT.
      vi.stubEnv("GIT_CONFIG_PARAMETERS", `'http.${base}/${REPO}.git.extraheader'='X-Theirs: parameters'`)
      const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch, gitBase: base })

      const err = await runOp(github, "push", { path: work, branch: "fl0/x" }).catch((e: Error) => e)

      expect(err).toBeInstanceOf(Error)
      expect(requests.length).toBeGreaterThan(0)
      for (const headers of requests) {
        expect(headers.authorization).toBe(`basic ${BASIC}`)
        expect(headers["x-theirs"]).toBeUndefined()
      }
      expect(rawAuth.every(n => n === 1)).toBe(true)
      expect(existsSync(helperRan)).toBe(false)
      expect(existsSync(askpassRan)).toBe(false)
      expect(String(err)).not.toContain(TOKEN)
      expect(String(err)).not.toContain(BASIC)
      expect(readFileSync(join(work, ".git", "config"), "utf8")).not.toContain(BASIC)
    })
  })
})

describe("fetchEnv", () => {
  const https = `https://github.com/${REPO}.git`
  const basic = Buffer.from("x-access-token:ghs_one").toString("base64")
  // The GIT_CONFIG_* pairs an env sets, in order.
  const config = (env: Record<string, string>) =>
    Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]])

  it("fetches as the App over https, even from an ssh remote", async () => {
    vi.stubEnv("FL0_GITHUB_APP_ID", "42")
    vi.stubEnv("FL0_GITHUB_APP_KEY", keyPath)
    vi.stubEnv("FL0_GITHUB_APP_INSTALLATION", "7")
    const { github } = adapter([], { fetch: stubApi(appRoutes()).fetch })

    const env = await github.fetchEnv(`git@github.com:${REPO}.git`)

    expect(config(env)).toEqual(expect.arrayContaining([
      [`http.${https}.extraheader`, `AUTHORIZATION: basic ${basic}`],
      ["credential.helper", ""],
      [`url.${https}.insteadOf`, `git@github.com:${REPO}.git`],
    ]))
    expect(env.GIT_CONFIG_PARAMETERS).toBe("")
  })

  it("reports the App's own error when the App is set up but can't get a token, rather than fetch unauthenticated", async () => {
    vi.stubEnv("FL0_GITHUB_APP_ID", "42")
    vi.stubEnv("FL0_GITHUB_APP_KEY", keyPath)
    vi.stubEnv("FL0_GITHUB_APP_INSTALLATION", "7")
    const routes = { ...appRoutes(), "POST /app/installations/7/access_tokens": () => ({ status: 500, body: { message: "token minting broke" } }) }
    const { github } = adapter([], { fetch: stubApi(routes).fetch })

    await expect(github.fetchEnv(`https://github.com/${REPO}.git`)).rejects.toThrow(/500|token minting broke/)
  })

  it.each([
    ["without the App", `https://github.com/${REPO}.git`],
    ["for a remote that isn't GitHub", "/tmp/some/remote.git"],
  ])("fetches unauthenticated %s, with no stored login to fall back on", async (_, url) => {
    const { github } = adapter([], { app: null })

    const env = await github.fetchEnv(url)

    expect(JSON.stringify(env)).not.toMatch(/AUTHORIZATION/i)
    expect(config(env)).toEqual(expect.arrayContaining([["credential.helper", ""], [`http.${url}.extraheader`, ""]]))
  })
})
