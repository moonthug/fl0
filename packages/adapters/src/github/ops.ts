import { fieldHelp } from "@fl0/graph"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { type OpDef, OpRefused } from "../adapter.ts"
import { hasMarker, withMarker } from "../idempotency.ts"
import type { GithubClient } from "./client.ts"
import { pushThroughApi } from "./api-push.ts"
import { GhError, repoFromRemote } from "./gh.ts"
import { diffLines, Finding, fixedReplies, IMAGE, listFindings, openFindings, ReviewDraft, ReviewImage } from "./review.ts"

// Store node args arrive as strings, so numbers and flags accept their string forms too.
const Num = z.coerce.number().int().positive()
const Flag = z.union([z.boolean(), z.stringbool()])
const Repo = z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional()
  .meta(fieldHelp(["The GitHub repo, as owner/name, such as `acme/widgets`.", "Left out, the server's own: `FL0_GITHUB_REPO`, or the origin remote of the folder fl0 runs in."], ["acme/widgets"]))
const PrNumber = Num.meta(fieldHelp(["The pull request's number, such as `42` or `{{nodes.pr.output.number}}`."], ["{{nodes.pr.output.number}}"]))
// A template renders a list as JSON, so a store node's list of objects arrives as that text.
const JsonList = <T extends z.ZodType>(item: T) => z.preprocess(v => (typeof v === "string" ? JSON.parse(v) : v), z.array(item))
const List = z.union([z.array(z.string()), z.string().transform(s => s.split(",").map(x => x.trim()).filter(Boolean))])

const op = <I extends z.ZodType, O extends z.ZodType>(def: OpDef<I, O>) => def

// Branches push never writes to, whatever the repo's default branch is.
const PROTECTED = new Set(["main", "master"])

// A run's folder, turned into a prefix of each screenshot's file name; no leading slash and no . or .. segments keep that prefix plain.
const Folder = z.string().regex(/^(?!\/)(?!.*(^|\/)\.{1,2}(\/|$))[\w ./-]+$/)

const UPLOAD_TRIES = 3
const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" }

// One pre-release a month, as a release holds at most 1,000 files, and old ones stay so old PRs keep their images.
async function monthRelease(client: GithubClient, now: () => number, repo: string) {
  const month = new Date(now()).toISOString().slice(0, 7)
  const tag = `review-screenshots-${month}`
  type Release = { id: number; upload_url: string; assets: { name: string; browser_download_url: string }[] }
  const get = async (): Promise<Release | undefined> => {
    const args = ["api", `repos/${repo}/releases/tags/${tag}`]
    const found = await client.raw(args)
    if (found.exitCode === 0) return JSON.parse(found.stdout) as Release
    if (!/HTTP 404/.test(found.stderr)) throw new GhError(args, found)
  }

  const existing = await get()
  if (existing) return existing
  const made = await withBody({ tag_name: tag, name: `Review screenshots ${month}`, prerelease: true, make_latest: "false" }, async file => {
    const args = ["api", "--method", "POST", `repos/${repo}/releases`, "--input", file]
    const result = await client.raw(args)
    if (result.exitCode === 0) return JSON.parse(result.stdout) as Release
    // Another run made the month's release first: use theirs.
    if (/HTTP 422/.test(result.stderr) && /already_exists/.test(result.stdout + result.stderr)) return undefined
    throw new GhError(args, result)
  })
  const release = made ?? (await get())
  if (!release) throw new Error(`github: release ${tag} is neither there nor makeable`)

  return release
}

// Images already on the release, from an earlier try, are kept rather than uploaded again.
async function uploadToRelease(client: GithubClient, now: () => number, repoInput: string | undefined, dir: string, folder: string, names: string[], fresh: Set<string>): Promise<ReviewImage[]> {
  const repo = await client.repo(repoInput)
  const release = await monthRelease(client, now, repo)
  const base = release.upload_url.replace(/\{.*\}$/, "")
  const prefix = folder.replaceAll("/", "-")
  const images: ReviewImage[] = []
  for (const name of names) {
    const file = `${prefix}-${name}`
    let asset = release.assets.find(a => a.name === file)
    if (!asset) {
      const type = TYPES[name.split(".").pop()!.toLowerCase()]!
      asset = await client.json<{ name: string; browser_download_url: string }>(
        ["api", "--method", "POST", `${base}?name=${encodeURIComponent(file)}`, "-H", `Content-Type: ${type}`, "--input", join(dir, name)])
      fresh.add(name)
    }
    images.push({ name, url: asset.browser_download_url, fresh: fresh.has(name) })
  }

  return images
}

// Runs fn with body written to a temp file for `gh api --input`, as base64 images are too big for argv.
async function withBody<T>(body: unknown, fn: (file: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "fl0-gh-"))
  const file = join(dir, "body.json")
  try {
    await writeFile(file, JSON.stringify(body))

    return await fn(file)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// git's env for a push or fetch as the App: the token rides in a header set here, so it never reaches argv, .git/config or a remote.
// Every key names the exact URL, the most specific match, so nothing in the person's git config can outrank it.
// Without basic, git goes unauthenticated; aliases, such as an ssh remote for the repo, are sent to url instead.
export function pushEnv(url: string, basic?: string, aliases: string[] = []): Record<string, string> {
  const config: [string, string][] = [
    // An empty extraheader drops every one inherited from system, global or local config, so only the App's goes out.
    [`http.${url}.extraheader`, ""],
    ...(basic ? [[`http.${url}.extraheader`, `AUTHORIZATION: basic ${basic}`] as [string, string]] : []),
    // Empty helpers reset the list, so a stored login such as gh's credential helper can't answer for the App.
    ["credential.helper", ""],
    [`credential.${url}.helper`, ""],
    // Cleared as well as skipped through GIT_ASKPASS, so a person's askpass program never answers for the App.
    ["core.askPass", ""],
    // Rules mapping the URL to itself are the longest match, so a person's insteadOf can't send the push over their own login.
    [`url.${url}.insteadOf`, url],
    [`url.${url}.pushInsteadOf`, url],
    ...aliases.map(alias => [`url.${url}.insteadOf`, alias] as [string, string]),
  ]
  const env: Record<string, string> = {
    GIT_TERMINAL_PROMPT: "0",
    // Empty, not unset: git then skips core.askPass and SSH_ASKPASS too, so no prompt program can supply a password.
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    // git reads an inherited `git -c` after GIT_CONFIG_COUNT, so one could add a header after the App's.
    GIT_CONFIG_PARAMETERS: "",
    GIT_CONFIG_COUNT: String(config.length),
  }
  config.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key
    env[`GIT_CONFIG_VALUE_${i}`] = value
  })

  return env
}

// name and email suit `git -c user.name/user.email`; author is the same as one `name <email>` string.
const Identity = z.object({ name: z.string(), email: z.string(), author: z.string() })
const PullRequestRef = z.object({ number: z.number().int(), url: z.string() })

export const PullRequest = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string().describe("The pull request's description, as Markdown; empty when it has none."),
  url: z.string(),
  head: z.string(),
  base: z.string(),
  state: z.string(),
  draft: z.boolean(),
  author: z.string(),
  fork: z.boolean().optional().describe("True when it comes from a fork, whose branch only shares a name with one in the repo; left out otherwise."),
})

export const Check = z.object({
  name: z.string(),
  workflow: z.string(),
  state: z.string(),
  bucket: z.enum(["pass", "fail", "pending", "skipping", "cancel"]),
  link: z.string(),
})

type GhPullRequest = {
  number: number; title: string; url: string; headRefName: string; baseRefName: string
  state: string; isDraft: boolean; author: { login: string } | null; body?: string | null; isCrossRepository?: boolean
}

type GhReview = {
  state: string; url: string; body: string; author: { login: string } | null
  comments: { nodes: { path: string; line: number | null; originalLine: number | null; body: string }[] }
}

const REVIEW_QUERY = `query($id: ID!) { node(id: $id) { ... on PullRequestReview {
  state url body author { login }
  comments(first: 100) { nodes { path line originalLine body } }
} } }`

const PR_FIELDS = "number,title,url,body,headRefName,baseRefName,state,isDraft,author,isCrossRepository"

const toPullRequest = (pr: GhPullRequest): z.infer<typeof PullRequest> => ({
  number: pr.number, title: pr.title, body: pr.body ?? "", url: pr.url, head: pr.headRefName, base: pr.baseRefName,
  state: pr.state, draft: pr.isDraft, author: pr.author?.login ?? "", ...(pr.isCrossRepository ? { fork: true } : {}),
})

// mergeable is null while GitHub is still working it out, and stays null for a closed PR.
type GhPullRequestRest = {
  number: number; title: string; body?: string | null; html_url: string; state: string; merged: boolean; mergeable: boolean | null
  user: { login: string } | null; head: { ref: string; sha: string }; base: { ref: string }
}

export const PullRequestState = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string().describe("The pull request's description, as Markdown; empty when it has none."),
  url: z.string(),
  author: z.string(),
  open: z.boolean(),
  merged: z.boolean(),
  head: z.string(),
  headSha: z.string(),
  base: z.string(),
  mergeable: z.enum(["mergeable", "conflicting", "unknown"]),
})

const toPullRequestState = (pr: GhPullRequestRest): z.infer<typeof PullRequestState> => ({
  number: pr.number, title: pr.title, body: pr.body ?? "", url: pr.html_url, author: pr.user?.login ?? "",
  open: pr.state === "open", merged: pr.merged, head: pr.head.ref, headSha: pr.head.sha, base: pr.base.ref,
  mergeable: pr.mergeable === null ? "unknown" : pr.mergeable ? "mergeable" : "conflicting",
})

// The overall verdict: any failure fails, else anything unfinished is pending.
export function summarise(checks: z.infer<typeof Check>[]): "pass" | "fail" | "pending" | "none" {
  if (checks.length === 0) return "none"
  if (checks.some(c => c.bucket === "fail" || c.bucket === "cancel")) return "fail"
  if (checks.some(c => c.bucket === "pending")) return "pending"

  return "pass"
}

export function githubOps(client: GithubClient, sleep: (ms: number) => Promise<void>, now: () => number) {
  const readChecksOnce = async (repo: string, number: number, signal?: AbortSignal) => {
    const args = ["pr", "checks", String(number), "--repo", repo, "--json", "name,workflow,state,bucket,link"]
    const result = await client.raw(args, signal)
    // gh exits 8 while pending and 1 on failure, but still prints the checks.
    if (result.stdout.trim().startsWith("[")) return z.array(Check).parse(JSON.parse(result.stdout))
    if (/no checks reported/i.test(result.stderr)) return []
    throw new GhError(args, result)
  }

  // Every page of a list, in one array.
  const all = async <T>(path: string, signal?: AbortSignal) => (await client.json<T[][]>(["api", "--paginate", "--slurp", `${path}?per_page=100`], signal)).flat()

  return {
    openPullRequest: op({
      effect: "idempotent",
      input: z.object({
        repo: Repo,
        head: z.string().min(1).meta(fieldHelp(["The branch with the changes, already pushed, such as `{{run.branch}}`.", "A PR already open from it to base is reused, not opened twice."], ["{{run.branch}}"])),
        // Empty is `main` too, so a Flow can pass a stacked ticket's blocker branch or nothing through one template.
        base: z.string().default("main").transform(b => b || "main").meta(fieldHelp(["The branch the changes are to be merged into, such as a blocker's branch a stacked ticket builds on. Defaults to `main`, empty too."], ["{{trigger.base}}"])),
        title: z.string().min(1).meta(fieldHelp(["The pull request's title.", "`{{trigger.issue.key}} {{trigger.issue.title}}`"], ["{{trigger.issue.key}} {{trigger.issue.title}}"])),
        body: z.string().default("").meta(fieldHelp(["The pull request's description, in Markdown. Defaults to empty.", "`{{nodes.build.output.summary}}`"], ["{{nodes.build.output.summary}}"])),
        draft: Flag.default(false).meta(fieldHelp(["`true` opens it as a draft, and puts a PR already open back to draft too. Defaults to `false`."])),
        update: Flag.default(false).meta(fieldHelp(["`true` gives a PR already open this title and body. Defaults to `false`, leaving it as it is."])),
        labels: List.default([]).meta(fieldHelp(["Label names to give it, separated by commas, such as `self-improvement`; each must already exist in the repo. Defaults to none.", "A PR already open gets them too."], ["self-improvement"])),
      }),
      output: PullRequestRef.extend({ created: z.boolean() }),
      run: async input => {
        const repo = await client.repo(input.repo)
        // A retried node finds the PR it opened last time rather than failing on a duplicate.
        const open = await client.json<GhPullRequest[]>(["pr", "list", "--repo", repo, "--head", input.head, "--state", "open", "--json", PR_FIELDS])
        const existing = open.find(pr => pr.baseRefName === input.base)
        if (existing) {
          const { number, url } = existing
          if (input.draft && !existing.isDraft) await client.run(["pr", "ready", String(number), "--repo", repo, "--undo"])
          if (input.update) await client.run(["api", "--method", "PATCH", `repos/${repo}/pulls/${number}`, "-f", `title=${input.title}`, "-f", `body=${input.body}`])
          if (input.labels.length) await client.run(["pr", "edit", String(number), "--repo", repo, "--add-label", input.labels.join(",")])

          return { number, url, created: false }
        }

        // gh pr create would fail with GitHub's "No commits between" and be retried; say what happened instead.
        const compare = await client.json<{ ahead_by: number }>(["api", `repos/${repo}/compare/${encodeURIComponent(input.base)}...${encodeURIComponent(input.head)}`])
        if (compare.ahead_by === 0) throw new OpRefused(`github: ${input.head} has no commits that ${input.base} lacks, so there is nothing to open a pull request for`)

        const args = ["pr", "create", "--repo", repo, "--head", input.head, "--base", input.base, "--title", input.title, "--body", input.body, ...input.labels.flatMap(l => ["--label", l])]
        const url = (await client.run(input.draft ? [...args, "--draft"] : args)).trim().split("\n").pop()!
        const number = Number(/\/pull\/(\d+)/.exec(url)?.[1])
        if (!number) throw new Error(`github: gh pr create printed no PR url: ${url}`)

        return { number, url, created: true }
      },
    }),

    readyPullRequest: op({
      effect: "idempotent",
      input: z.object({ repo: Repo, number: Num.meta(fieldHelp(["The number of the draft pull request to mark ready for review, such as `{{nodes.pr.output.number}}`."], ["{{nodes.pr.output.number}}"])) }),
      output: z.object({ number: z.number().int() }),
      run: async input => {
        await client.run(["pr", "ready", String(input.number), "--repo", await client.repo(input.repo)])

        return { number: input.number }
      },
    }),

    // Posts a COMMENT review, as GitHub lets no author approve or ask for changes on their own PR.
    postReview: op({
      effect: "write",
      input: z.object({
        repo: Repo,
        number: PrNumber,
        commit: z.string().min(1).meta(fieldHelp(["The sha of the commit that was reviewed; line comments are placed on it.", "`{{nodes.push.output.sha}}`"], ["{{nodes.push.output.sha}}"])),
        name: z.string().min(1).meta(fieldHelp(["Which review this is, shown as its heading, such as `Code and tests`."], ["Code and tests"])),
        approved: Flag.meta(fieldHelp(["`true` if the review passed, `false` if it asks for changes, such as `{{nodes.review.output.approved}}`.", "It is posted as a comment either way, as GitHub lets no one approve their own PR."], ["{{nodes.review.output.approved}}"])),
        summary: z.string().default("").meta(fieldHelp(["The review's summary, in Markdown. Defaults to empty.", "`{{nodes.review.output.summary}}`"], ["{{nodes.review.output.summary}}"])),
        findings: JsonList(Finding).default([]).meta(fieldHelp(["The findings, as a JSON list of `{ file, line, body }`, such as an agent's output; one on a changed line becomes a comment on it. Defaults to none.", "`{{nodes.review.output.findings}}`", "`[{ \"file\": \"src/app.ts\", \"line\": 12, \"body\": \"Handle the empty list.\" }]`"], ["{{nodes.review.output.findings}}"])),
        model: z.string().optional().meta(fieldHelp(["The model that reviewed, shown in the review, such as `claude-sonnet-5-5`."], ["claude-sonnet-5-5"])),
        // How complex the change was scored, which picked the model, and why.
        score: z.string().optional().meta(fieldHelp(["How complex the change was scored, which picked the model, shown in the review, such as `3`."], ["3"])),
        why: z.string().optional().meta(fieldHelp(["Why the change got that score, shown in the review."], ["{{nodes.review.output.why}}"])),
        images: JsonList(ReviewImage).default([]).meta(fieldHelp(["Screenshots from publishImages, as a JSON list; each shows under the finding that names it. Defaults to none.", "`{{nodes.screenshots.output.images}}`"], ["{{nodes.screenshots.output.images}}"])),
        uploaded: Flag.default(true).meta(fieldHelp(["publishImages' `uploaded`: `false` says in the review that its screenshots couldn't be uploaded. Defaults to `true`."])),
      }),
      output: z.object({
        id: z.number().int(),
        url: z.string(),
        name: z.string(),
        approved: z.boolean(),
        // Each with the id replyFixed takes.
        findings: z.array(Finding.extend({ id: z.string().optional() })),
        markdown: z.string(),
      }),
      run: async input => {
        const pull = `repos/${await client.repo(input.repo)}/pulls/${input.number}`
        const findings = input.findings.map(f => ({ ...f, ...(f.file && { file: f.file.replace(/^\.\//, "") }) }))
        const files = findings.some(f => f.file && f.line) ? await all<{ filename: string; patch?: string }>(`${pull}/files`) : []
        const lines = new Map(files.map(f => [f.filename, diffLines(f.patch ?? "")]))
        const onDiff = (f: Finding) => Boolean(f.file && f.line && lines.get(f.file)?.has(f.line))

        const send = (draft: ReviewDraft) => withBody({ commit_id: input.commit, event: "COMMENT", body: draft.body, comments: draft.comments }, async file => {
          const args = ["api", "--method", "POST", `${pull}/reviews`, "--input", file]
          const result = await client.raw(args)
          if (result.exitCode === 0) return JSON.parse(result.stdout) as { id: number; html_url: string }
          // One line GitHub won't take refuses the whole review.
          if (draft.comments.length && /HTTP 422/.test(result.stderr)) return undefined
          throw new GhError(args, result)
        })

        let draft = new ReviewDraft(input, findings, onDiff)
        let review = await send(draft)
        if (!review) {
          draft = new ReviewDraft(input, findings, () => false)
          review = (await send(draft))!
        }
        const comments = draft.comments.length ? await all<{ id: number; body: string }>(`${pull}/reviews/${review.id}/comments`) : []
        const identified = draft.identify(review.id, comments)

        return { id: review.id, url: review.html_url, name: input.name, approved: input.approved, findings: identified, markdown: listFindings(identified) }
      },
    }),

    // Answers each fixed finding with the commit that fixed it, once, however often it is told.
    replyFixed: op({
      effect: "idempotent",
      input: z.object({
        repo: Repo,
        number: PrNumber,
        commit: z.string().min(1).meta(fieldHelp(["The sha of the commit that fixed the findings, named in each reply, such as `{{nodes.push.output.sha}}`."], ["{{nodes.push.output.sha}}"])),
        fixed: JsonList(z.string()).default([]).meta(fieldHelp(["The ids of the fixed findings, from postReview's output, as a JSON list. Each is answered once, however often it is given. Defaults to none.", "`{{nodes.build.output.fixed}}`"], ["{{nodes.build.output.fixed}}"])),
      }),
      output: z.object({ replied: z.array(z.string()) }),
      run: async input => {
        if (!input.fixed.length) return { replied: [] }
        const repo = await client.repo(input.repo)
        const pull = `repos/${repo}/pulls/${input.number}`
        const conversationPath = `repos/${repo}/issues/${input.number}/comments`
        const [comments, reviews, conversation] = await Promise.all([
          all<{ id: number; body: string; in_reply_to_id?: number }>(`${pull}/comments`),
          all<{ id: number; html_url: string }>(`${pull}/reviews`),
          all<{ body: string }>(conversationPath),
        ])
        const { threads, note } = fixedReplies(input.fixed, input.commit, { comments, reviews, conversation })

        for (const { commentId, body } of threads) await client.run(["api", "--method", "POST", `${pull}/comments/${commentId}/replies`, "-f", `body=${body}`])
        if (note) await client.run(["api", "--method", "POST", conversationPath, "-f", `body=${note.body}`])

        return { replied: [...threads.map(t => t.id), ...(note?.ids ?? [])] }
      },
    }),

    comment: op({
      effect: "keyed",
      input: z.object({
        repo: Repo,
        number: Num.meta(fieldHelp(["The number of the issue or pull request to comment on, such as `{{trigger.number}}`."], ["{{trigger.number}}"])),
        body: z.string().min(1).meta(fieldHelp(["The comment, in Markdown, filled in from `{{…}}` templates.", "`Pull request: {{nodes.pr.output.url}}`"], ["Pull request: {{nodes.pr.output.url}}"])),
      }),
      output: z.object({ id: z.number().int(), url: z.string() }),
      run: async (input, { key, signal }) => {
        const path = `repos/${await client.repo(input.repo)}/issues/${input.number}/comments`
        // An earlier attempt of this visit may have posted before it failed, so its comment is returned rather than posted again.
        const posted = (await all<{ id: number; body: string | null; html_url: string }>(path, signal)).find(c => hasMarker(c.body, key))
        if (posted) return { id: posted.id, url: posted.html_url }
        const comment = await client.json<{ id: number; html_url: string }>(["api", "--method", "POST", path, "-f", `body=${withMarker(input.body, key)}`], signal)

        return { id: comment.id, url: comment.html_url }
      },
    }),

    react: op({
      effect: "idempotent",
      input: z.object({
        repo: Repo,
        commentId: Num.meta(fieldHelp(["The id of the comment to react to, such as pr.comment's `{{trigger.commentId}}`."], ["{{trigger.commentId}}"])),
        kind: z.enum(["issue", "review"]).default("issue").meta(fieldHelp(["`issue` (the default) for a comment in a PR's conversation, `review` for one on its diff."])),
        content: z.enum(["+1", "-1", "laugh", "confused", "heart", "hooray", "rocket", "eyes"]).meta(fieldHelp(["The reaction to add, such as `+1` or `eyes`."])),
      }),
      output: z.object({ id: z.number().int(), content: z.string() }),
      run: async input => {
        const repo = await client.repo(input.repo)
        const path = input.kind === "issue" ? "issues/comments" : "pulls/comments"
        const reaction = await client.json<{ id: number; content: string }>(
          ["api", "--method", "POST", `repos/${repo}/${path}/${input.commentId}/reactions`, "-f", `content=${input.content}`])

        return { id: reaction.id, content: reaction.content }
      },
    }),

    requestReviewer: op({
      effect: "idempotent",
      input: z.object({
        repo: Repo,
        number: PrNumber,
        reviewers: List.pipe(z.array(z.string().min(1)).min(1)).meta(fieldHelp(["The GitHub logins or org/team names to ask for a review, separated by commas.", "`octocat`, `octocat,acme/reviewers`"], ["octocat"])),
      }),
      output: z.object({ number: z.number().int(), reviewers: z.array(z.string()) }),
      run: async input => {
        await client.run(["pr", "edit", String(input.number), "--repo", await client.repo(input.repo), "--add-reviewer", input.reviewers.join(",")])

        return { number: input.number, reviewers: input.reviewers }
      },
    }),

    readChecks: op({
      effect: "read",
      input: z.object({
        repo: Repo,
        number: PrNumber,
        timeoutSec: z.coerce.number().nonnegative().default(1800).meta(fieldHelp(["Seconds to wait for every check to finish; past it the state is `pending`. Defaults to `1800`."])),
        intervalSec: z.coerce.number().positive().default(15).meta(fieldHelp(["Seconds between looks at the checks. Defaults to `15`."])),
        // CI can take a while to report its first check after a push.
        graceSec: z.coerce.number().nonnegative().default(120).meta(fieldHelp(["Seconds to keep looking while no check has reported yet, before the state is `none`. Defaults to `120`."])),
      }),
      output: z.object({ state: z.enum(["pass", "fail", "pending", "none"]), checks: z.array(Check) }),
      run: async (input, { signal }) => {
        const repo = await client.repo(input.repo)
        const started = now()
        const elapsed = () => (now() - started) / 1000

        // An aborted node stops looking, rather than polling on for up to timeoutSec.
        for (;; signal.throwIfAborted()) {
          const checks = await readChecksOnce(repo, input.number, signal)
          const state = summarise(checks)
          const waiting = state === "pending" || (state === "none" && elapsed() < input.graceSec)
          if (!waiting || elapsed() >= input.timeoutSec) return { state, checks }
          await sleep(input.intervalSec * 1000)
        }
      },
    }),

    // GitHub works out whether a PR merges in the background, so this waits while it says null.
    readPullRequest: op({
      effect: "read",
      input: z.object({
        repo: Repo,
        number: PrNumber,
        timeoutSec: z.coerce.number().nonnegative().default(60).meta(fieldHelp(["Seconds to wait for GitHub to work out whether the PR merges; past it `mergeable` is `unknown`. Defaults to `60`."])),
        intervalSec: z.coerce.number().positive().default(3).meta(fieldHelp(["Seconds between looks. Defaults to `3`."])),
      }),
      output: PullRequestState,
      run: async (input, { signal }) => {
        const repo = await client.repo(input.repo)
        const started = now()

        for (;; signal.throwIfAborted()) {
          const pr = await client.json<GhPullRequestRest>(["api", `repos/${repo}/pulls/${input.number}`], signal)
          const known = pr.mergeable !== null || pr.state !== "open"
          if (known || (now() - started) / 1000 >= input.timeoutSec) return toPullRequestState(pr)
          await sleep(input.intervalSec * 1000)
        }
      },
    }),

    // GitHub moves a PR itself once its base branch is deleted, so one already there is left alone.
    retargetPullRequest: op({
      effect: "idempotent",
      input: z.object({
        repo: Repo,
        number: PrNumber,
        base: z.string().min(1).meta(fieldHelp(["The branch the PR is to be merged into from now on, such as `main` once the branch it was stacked on has merged."], ["main"])),
      }),
      output: z.object({ number: z.number().int(), base: z.string(), changed: z.boolean() }),
      run: async input => {
        const path = `repos/${await client.repo(input.repo)}/pulls/${input.number}`
        const pr = await client.json<GhPullRequestRest>(["api", path])
        const changed = pr.base.ref !== input.base
        if (changed) await client.run(["api", "--method", "PATCH", path, "-f", `base=${input.base}`])

        return { number: input.number, base: input.base, changed }
      },
    }),

    // sha pins the merge to the commit that was approved or tested; GitHub refuses it if the head has moved since.
    mergePullRequest: op({
      // A second merge of a merged PR fails rather than merging anything again.
      effect: "idempotent",
      input: z.object({
        repo: Repo,
        number: PrNumber,
        method: z.enum(["squash", "merge", "rebase"]).default("squash").meta(fieldHelp(["How to merge: `squash` (the default), `merge` or `rebase`."])),
        sha: z.string().regex(/^[0-9a-f]{4,40}$/).optional().meta(fieldHelp(["The head commit that was approved or tested, such as `{{trigger.commit}}`.", "GitHub refuses the merge if the PR's head has moved since. Left out, any head is merged."], ["{{trigger.commit}}"])),
        title: z.string().min(1).optional().meta(fieldHelp(["The merge commit's title. Left out, GitHub's default.", "`{{nodes.pr.output.title}} (#{{trigger.number}})`"], ["{{nodes.pr.output.title}} (#{{trigger.number}})"])),
      }),
      output: z.object({ sha: z.string(), merged: z.boolean() }),
      run: async input => {
        const repo = await client.repo(input.repo)
        const args = ["api", "--method", "PUT", `repos/${repo}/pulls/${input.number}/merge`, "-f", `merge_method=${input.method}`]
        if (input.sha) args.push("-f", `sha=${input.sha}`)
        if (input.title) args.push("-f", `commit_title=${input.title}`)
        const merged = await client.json<{ sha: string; merged: boolean }>(args)

        return { sha: merged.sha, merged: merged.merged }
      },
    }),

    // A user's permission on the repo: admin, write, read or none; GitHub answers 404 for someone it doesn't know.
    permission: op({
      effect: "read",
      input: z.object({ repo: Repo, user: z.string().regex(/^[A-Za-z0-9-]+(\[bot\])?$/).meta(fieldHelp(["The GitHub login to look up, such as a comment's author: `{{trigger.author}}`.", "Someone GitHub doesn't know has permission `none`."], ["{{trigger.author}}"])) }),
      output: z.object({ user: z.string(), permission: z.string() }),
      run: async input => {
        const repo = await client.repo(input.repo)
        const args = ["api", `repos/${repo}/collaborators/${input.user}/permission`]
        const result = await client.raw(args)
        if (result.exitCode !== 0 && /HTTP 404/.test(result.stderr)) return { user: input.user, permission: "none" }
        if (result.exitCode !== 0) throw new GhError(args, result)

        return { user: input.user, permission: (JSON.parse(result.stdout) as { permission: string }).permission }
      },
    }),

    // Who commits and pushes, so a commit can carry the App's name before the push op sends it.
    identity: op({
      effect: "read",
      input: z.object({ repo: Repo }),
      output: Identity,
      run: async input => {
        await client.repo(input.repo)

        return client.identity()
      },
    }),

    push: op({
      effect: "idempotent",
      input: z.object({
        repo: Repo,
        path: z.string().min(1).meta(fieldHelp(["The folder whose HEAD is pushed, such as `{{run.workspace}}`."], ["{{run.workspace}}"])),
        // No refspec syntax, so a branch can't name a second destination or a forced update.
        branch: z.string().regex(/^(?![-+])[^\s:^~?*[\\]+$/).meta(fieldHelp(["The branch to push to, such as `{{run.branch}}`.", "Never `main`, `master` or the repo's default branch."], ["{{run.branch}}"])),
        force: Flag.default(false).meta(fieldHelp(["`true` replaces whatever the branch holds on GitHub, even commits the workspace doesn't have. Defaults to `false`."])),
      }),
      output: z.object({
        branch: z.string(),
        // The commit the branch is at now, on GitHub too.
        sha: z.string(),
        identity: Identity,
        // How the commits got there, so a run's event log shows it.
        signCommits: z.enum(["off", "github"]),
      }),
      run: async input => {
        // Read first, so an unknown mode stops push before anything reaches GitHub.
        const signCommits = client.signCommits
        const repo = await client.repo(input.repo)
        const branch = input.branch.replace(/^refs\/heads\//, "")
        // The App may get past branch protection a person's login would hit, so this op never writes to the main line.
        if (PROTECTED.has(branch)) throw new Error(`github: push won't write to ${branch}`)
        const view = await client.json<{ defaultBranchRef?: { name?: string } }>(["repo", "view", repo, "--json", "defaultBranchRef"])
        const base = view.defaultBranchRef?.name
        // Without a default branch to compare against, the push can't be shown safe, so it doesn't happen.
        if (!base) throw new Error(`github: push can't tell the default branch of ${repo}, so it won't push`)
        if (branch === base) throw new Error(`github: push won't write to ${branch}, the default branch of ${repo}`)
        const { token, identity } = await client.gitAuth(repo)
        const basic = Buffer.from(`x-access-token:${token}`).toString("base64")
        const url = `${client.gitBase}/${repo}.git`
        const ref = `refs/heads/${branch}`
        const env = pushEnv(url, basic)
        const git = async (what: string, args: string[], opts?: { encoding?: "base64" }) => {
          const result = await client.git(["-C", input.path, ...args], env, opts)
          if (result.exitCode !== 0) {
            const said = (result.stderr || result.stdout).replaceAll(token, "***").replaceAll(basic, "***").trim().slice(-500)
            throw new Error(`github: git ${what} ${repo} ${branch} exited ${result.exitCode}: ${said}`)
          }

          return result.stdout
        }
        // The remotes naming this repo, whose tracking refs `git push <remote>` would set.
        const sameRepo = async () => {
          const remotes = await client.git(["-C", input.path, "config", "--get-regexp", "^remote\\..*\\.url$"], {})
          return (remotes.exitCode === 0 ? remotes.stdout.split("\n") : []).flatMap(line => {
            const [, name, remoteUrl] = /^remote\.(.+)\.url (.+)$/.exec(line.trim()) ?? []
            return name && remoteUrl && repoFromRemote(remoteUrl)?.toLowerCase() === repo.toLowerCase() ? [name] : []
          })
        }
        // Pushed to a URL or through the API, git updates no remote-tracking ref; set them, so the branch counts as pushed and the run's worktree can go.
        const recordPush = async (names: string[]) => {
          for (const name of names) await git("record the push of", ["update-ref", `refs/remotes/${name}/${branch}`, "HEAD"])
        }

        const head = async () => (await git("read the head pushed to", ["rev-parse", "HEAD"])).trim()

        // Only what the commit itself changes: a merge's base may hold a line git takes for a marker, such as a heading's `=======` underline.
        const conflictMarker = async (commit: string, parents: string[]) => {
          if (!parents.length) return undefined
          // A merge's own change is in the files that differ from every parent: the ones it had to resolve.
          const resolved = parents.length > 1 ? (await git("read the merge to push to", ["diff-tree", "--cc", "--name-only", "--no-commit-id", commit])).split("\n").filter(Boolean) : []
          if (parents.length > 1 && !resolved.length) return undefined
          const check = await client.git(["-C", input.path, "diff", "--check", parents[0]!, commit, ...(resolved.length ? ["--", ...resolved] : [])], env)
          const [, file, line] = /^(.+):(\d+): leftover conflict marker$/m.exec(check.stdout) ?? []

          return file ? { file, line } : undefined
        }

        const remotes = await sameRepo()
        // What the push would publish: the commits this repo's remotes lack, with what each adds (-c for a merge's own, no renames so a move counts).
        const log = await git("read the commits to push to", ["log", "--format=%x01%h%x00%s%x00%an%x00%ae%x00%cn%x00%ce%x00%H%x00%P", "--name-status", "--no-renames", "-c", "HEAD", "--not", ...remotes.map(name => `--remotes=${name}`)])
        for (const entry of log.split("\x01").slice(1)) {
          const [header = "", ...files] = entry.split("\n")
          const [sha, subject, an, ae, cn, ce, full = "", parents = ""] = header.split("\0")
          const who = an !== identity.name || ae !== identity.email ? `author is ${an}` : cn !== identity.name || ce !== identity.email ? `committer is ${cn}` : undefined
          // Through the API each commit is made again as the App; pushed by git, it would publish whoever git config named (ADR 0004).
          if (who && signCommits !== "github") throw new Error(`github: push won't publish ${sha} "${subject}": its ${who}, not ${identity.name}`)
          // Only the root folder `fl0 browse` writes to: a repo's own docs/screenshots/ is its to keep.
          const shot = files.flatMap(line => /^A+\t/.exec(line) ? [line.slice(line.indexOf("\t") + 1)] : []).find(file => file.startsWith("screenshots/") && IMAGE.test(file))
          if (shot) throw new Error(`github: push won't publish ${shot}: screenshots go on the pull request through publishImages, not into the repo`)
          // `git add -A` marks a conflicted file resolved as it stands, so a merge nobody resolved can be committed with its markers in.
          const marker = await conflictMarker(full, parents.split(" ").filter(Boolean))
          if (marker) throw new Error(`github: push won't publish ${marker.file}: line ${marker.line} is a conflict marker left by a merge nobody resolved (${sha})`)
        }

        if (signCommits === "github") {
          const post = <T>(method: string, path: string, body: unknown) =>
            withBody(body, file => client.json<T>(["api", "--method", method, `repos/${repo}/${path}`, "--input", file]))
          await pushThroughApi(client, { repo, branch, force: input.force, identity, remotes, path: input.path, git, post })
          await recordPush(remotes)

          return { branch, sha: await head(), identity, signCommits }
        }

        // --no-verify, because a pre-push hook in the workspace would run with the token in its env.
        const args = ["push", "--no-verify", url, `HEAD:${ref}`]
        // ls-remote matches patterns by tail, so only the line for exactly this ref counts; none means the branch doesn't exist yet.
        const listed = await git("ls-remote", ["ls-remote", url, ref])
        const sha = listed.split("\n").map(line => line.split("\t")).find(([, name]) => name === ref)?.[0] ?? ""
        // A URL has no remote-tracking ref for a bare lease to check, so the lease names the sha the remote has now.
        if (input.force) args.push(`--force-with-lease=${ref}:${sha}`)
        // Said here in words a Run's log can act on, not left to git's "non-fast-forward"; a commit the workspace lacks is no ancestor either.
        else if (sha && (await client.git(["-C", input.path, "merge-base", "--is-ancestor", sha, "HEAD"], env)).exitCode !== 0) {
          throw new Error(`github: push won't replace ${branch}: HEAD doesn't contain ${sha.slice(0, 7)}, its head on GitHub, so the branch was rewritten (a rebase, squash or amend) or is behind. Bring commits in with git merge; only \`force\` replaces a branch`)
        }
        await git("push to", args)
        await recordPush(remotes)

        return { branch, sha: await head(), identity, signCommits }
      },
    }),

    // Uploads a folder of images to the month's pre-release, so no branch grows and the images show inline on a PR.
    publishImages: op({
      effect: "idempotent",
      input: z.object({
        repo: Repo,
        dir: z.string().min(1).meta(fieldHelp(["The folder on this machine the images (png, jpg, gif, webp) are read from.", "`{{run.workspace}}/screenshots`"], ["{{run.workspace}}/screenshots"])),
        // Prefixed to each file name so runs and rework rounds never overwrite each other.
        folder: Folder.meta(fieldHelp(["A prefix for each image's name, with `/` turned to `-`, so runs never overwrite each other's.", "No leading `/` and no `.` or `..` parts.", "`{{run.id}}/round-1`"], ["{{run.id}}/round-1"])),
      }),
      output: z.object({
        images: z.array(ReviewImage),
        // False once every try has failed: the review is still posted, and says it has no screenshots.
        uploaded: z.boolean(),
        // Why the last try failed.
        reason: z.string().optional(),
      }),
      run: async input => {
        const names = (await readdir(input.dir).catch(() => [] as string[])).filter(n => IMAGE.test(n)).sort()
        const fresh = new Set<string>()
        let images: ReviewImage[] = []
        let uploaded = true
        let reason: string | undefined
        if (names.length) {
          for (let attempt = 1; ; attempt++) {
            try {
              images = await uploadToRelease(client, now, input.repo, input.dir, input.folder, names, fresh)
              break
            } catch (err) {
              if (attempt >= UPLOAD_TRIES) {
                uploaded = false
                reason = err instanceof Error ? err.message : String(err)
                break
              }
              await sleep(5000 * 2 ** (attempt - 1))
            }
          }
        }

        return { images, uploaded, ...(reason && { reason }) }
      },
    }),

    // A review's summary and its line comments, as one Markdown text a builder can act on.
    readReview: op({
      effect: "read",
      input: z.object({ reviewId: z.string().min(1).meta(fieldHelp(["The review's id, such as pr.review's `{{trigger.reviewId}}`."], ["{{trigger.reviewId}}"])) }),
      output: z.object({
        state: z.string(), author: z.string(), url: z.string(), body: z.string(),
        comments: z.array(z.object({ path: z.string(), line: z.number().int().nullable(), body: z.string() })),
        markdown: z.string(),
      }),
      run: async ({ reviewId }) => {
        const { data } = await client.json<{ data: { node: GhReview | null } }>(["api", "graphql", "-f", `query=${REVIEW_QUERY}`, "-f", `id=${reviewId}`])
        if (!data.node) throw new Error(`github: no review ${reviewId}`)
        const { state, url, body } = data.node
        const author = data.node.author?.login ?? ""
        const comments = data.node.comments.nodes.map(c => ({ path: c.path, line: c.line ?? c.originalLine ?? null, body: c.body }))
        const notes = comments.map(c => `**\`${c.path}\`${c.line === null ? "" : ` line ${c.line}`}:** ${c.body}`)

        return { state, author, url, body, comments, markdown: [body.trim(), ...notes].filter(Boolean).join("\n\n") }
      },
    }),

    listPullRequests: op({
      effect: "read",
      input: z.object({
        repo: Repo,
        state: z.enum(["open", "closed", "merged", "all"]).default("open").meta(fieldHelp(["Which pull requests to list: `open` (the default), `closed`, `merged` or `all`."])),
        head: z.string().optional().meta(fieldHelp(["Only those from this branch, such as `{{run.branch}}`. Left out, any."], ["{{run.branch}}"])),
        base: z.string().optional().meta(fieldHelp(["Only those into this branch, such as `main`. Left out, any."], ["main"])),
        label: z.string().optional().meta(fieldHelp(["Only those with this label, such as `ready`. Left out, any."], ["ready"])),
        limit: z.coerce.number().int().positive().max(200).default(30).meta(fieldHelp(["The most to list, up to `200`. Defaults to `30`."])),
      }),
      output: z.object({ pullRequests: z.array(PullRequest) }),
      run: async input => {
        const args = ["pr", "list", "--repo", await client.repo(input.repo), "--state", input.state, "--limit", String(input.limit), "--json", PR_FIELDS]
        if (input.head) args.push("--head", input.head)
        if (input.base) args.push("--base", input.base)
        if (input.label) args.push("--label", input.label)

        return { pullRequests: (await client.json<GhPullRequest[]>(args)).map(toPullRequest) }
      },
    }),

    // What a PR's latest reviews still ask for, so a Run that reworks it starts from them.
    openFindings: op({
      effect: "read",
      input: z.object({
        repo: Repo,
        number: Num.optional().meta(fieldHelp(["The pull request's number, such as `{{nodes.pr.output.number}}`. Give this or head."], ["{{nodes.pr.output.number}}"])),
        head: z.string().optional().meta(fieldHelp(["Or the branch of the open pull request to read, such as `{{run.branch}}`. With no open pull request from it, there is nothing open."], ["{{run.branch}}"])),
      }),
      output: z.object({
        number: z.number().int().nullable(),
        reviews: z.array(z.object({ id: z.number().int(), name: z.string(), author: z.string(), approved: z.boolean(), url: z.string(), submittedAt: z.string() })),
        findings: z.array(Finding.extend({ id: z.string().optional(), review: z.string(), author: z.string(), url: z.string() })),
        markdown: z.string(),
      }),
      run: async input => {
        if (!input.number && !input.head) throw new Error("github: openFindings needs number or head")
        const repo = await client.repo(input.repo)
        const number = input.number ?? (await client.json<GhPullRequest[]>(["pr", "list", "--repo", repo, "--head", input.head!, "--state", "open", "--json", PR_FIELDS]))[0]?.number
        if (!number) return { number: null, reviews: [], findings: [], markdown: "" }

        const pull = `repos/${repo}/pulls/${number}`
        const [reviews, comments, conversation] = await Promise.all([
          all<Parameters<typeof openFindings>[0]["reviews"][number]>(`${pull}/reviews`),
          all<Parameters<typeof openFindings>[0]["comments"][number]>(`${pull}/comments`),
          all<{ body: string }>(`repos/${repo}/issues/${number}/comments`),
        ])

        return { number, ...openFindings({ reviews, comments, conversation }) }
      },
    }),
  }
}
