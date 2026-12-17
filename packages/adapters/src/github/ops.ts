import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type { OpDef } from "../adapter.ts"
import type { GithubClient } from "./client.ts"
import { pushThroughApi } from "./api-push.ts"
import { GhError, repoFromRemote } from "./gh.ts"

// Store node args arrive as strings, so numbers and flags accept their string forms too.
const Num = z.coerce.number().int().positive()
const Flag = z.union([z.boolean(), z.stringbool()])
const Repo = z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional()
const List = z.union([z.array(z.string()), z.string().transform(s => s.split(",").map(x => x.trim()).filter(Boolean))])

const op = <I extends z.ZodType, O extends z.ZodType>(def: OpDef<I, O>) => def

// Branches push never writes to, whatever the repo's default branch is.
const PROTECTED = new Set(["main", "master"])

// A run's folder, turned into a prefix of each screenshot's file name; no leading slash and no . or .. segments keep that prefix plain.
const Folder = z.string().regex(/^(?!\/)(?!.*(^|\/)\.{1,2}(\/|$))[\w ./-]+$/)
const IMAGE = /\.(png|jpe?g|gif|webp)$/i

type Image = { name: string; url: string }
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
async function uploadToRelease(client: GithubClient, now: () => number, repoInput: string | undefined, dir: string, folder: string, names: string[]): Promise<Image[]> {
  const repo = await client.repo(repoInput)
  const release = await monthRelease(client, now, repo)
  const base = release.upload_url.replace(/\{.*\}$/, "")
  const prefix = folder.replaceAll("/", "-")
  const images: Image[] = []
  for (const name of names) {
    const file = `${prefix}-${name}`
    let asset = release.assets.find(a => a.name === file)
    if (!asset) {
      const type = TYPES[name.split(".").pop()!.toLowerCase()]!
      asset = await client.json<{ name: string; browser_download_url: string }>(
        ["api", "--method", "POST", `${base}?name=${encodeURIComponent(file)}`, "-H", `Content-Type: ${type}`, "--input", join(dir, name)])
    }
    images.push({ name, url: asset.browser_download_url })
  }

  return images
}

// The browser review's part of the PR comment: why the PR opened if it didn't approve, then each finding above the screenshot it names.
function browserSection(input: { summary?: string; findings?: string[]; approved?: boolean }, images: Image[], uploaded: boolean): string {
  const names = (finding: string, image: Image) => finding.includes(image.name) || finding.includes(image.name.replace(IMAGE, ""))
  const show = (i: Image) => `![${i.name}](${i.url})`
  const findings = input.findings ?? []
  const parts = [
    input.approved === false ? "The pull request was opened with the browser review's findings unresolved, as its tries ran out." : "",
    input.summary?.trim() ?? "",
    ...findings.flatMap(f => [f.trim(), ...images.filter(i => names(f, i)).map(show)]),
    ...images.filter(i => !findings.some(f => names(f, i))).flatMap(i => [`**${i.name}**`, show(i)]),
    uploaded ? "" : "The screenshots couldn't be uploaded.",
  ]

  return parts.filter(Boolean).join("\n\n")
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
  url: z.string(),
  head: z.string(),
  base: z.string(),
  state: z.string(),
  draft: z.boolean(),
  author: z.string(),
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
  state: string; isDraft: boolean; author: { login: string } | null
}

type GhReview = {
  state: string; url: string; body: string; author: { login: string } | null
  comments: { nodes: { path: string; line: number | null; originalLine: number | null; body: string }[] }
}

const REVIEW_QUERY = `query($id: ID!) { node(id: $id) { ... on PullRequestReview {
  state url body author { login }
  comments(first: 100) { nodes { path line originalLine body } }
} } }`

const PR_FIELDS = "number,title,url,headRefName,baseRefName,state,isDraft,author"

const toPullRequest = (pr: GhPullRequest): z.infer<typeof PullRequest> => ({
  number: pr.number, title: pr.title, url: pr.url, head: pr.headRefName, base: pr.baseRefName,
  state: pr.state, draft: pr.isDraft, author: pr.author?.login ?? "",
})

// mergeable is null while GitHub is still working it out, and stays null for a closed PR.
type GhPullRequestRest = {
  number: number; title: string; html_url: string; state: string; merged: boolean; mergeable: boolean | null
  user: { login: string } | null; head: { ref: string; sha: string }; base: { ref: string }
}

export const PullRequestState = z.object({
  number: z.number().int(),
  title: z.string(),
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
  number: pr.number, title: pr.title, url: pr.html_url, author: pr.user?.login ?? "",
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
  const readChecksOnce = async (repo: string, number: number) => {
    const args = ["pr", "checks", String(number), "--repo", repo, "--json", "name,workflow,state,bucket,link"]
    const result = await client.raw(args)
    // gh exits 8 while pending and 1 on failure, but still prints the checks.
    if (result.stdout.trim().startsWith("[")) return z.array(Check).parse(JSON.parse(result.stdout))
    if (/no checks reported/i.test(result.stderr)) return []
    throw new GhError(args, result)
  }

  return {
    openPullRequest: op({
      input: z.object({
        repo: Repo,
        head: z.string().min(1),
        base: z.string().min(1).default("main"),
        title: z.string().min(1),
        body: z.string().default(""),
        draft: Flag.default(false),
      }),
      output: PullRequestRef.extend({ created: z.boolean() }),
      run: async input => {
        const repo = await client.repo(input.repo)
        // A retried node finds the PR it opened last time rather than failing on a duplicate.
        const open = await client.json<GhPullRequest[]>(["pr", "list", "--repo", repo, "--head", input.head, "--state", "open", "--json", PR_FIELDS])
        const existing = open.find(pr => pr.baseRefName === input.base)
        if (existing) return { number: existing.number, url: existing.url, created: false }

        const args = ["pr", "create", "--repo", repo, "--head", input.head, "--base", input.base, "--title", input.title, "--body", input.body]
        const url = (await client.run(input.draft ? [...args, "--draft"] : args)).trim().split("\n").pop()!
        const number = Number(/\/pull\/(\d+)/.exec(url)?.[1])
        if (!number) throw new Error(`github: gh pr create printed no PR url: ${url}`)

        return { number, url, created: true }
      },
    }),

    comment: op({
      input: z.object({ repo: Repo, number: Num, body: z.string().min(1) }),
      output: z.object({ id: z.number().int(), url: z.string() }),
      run: async input => {
        const repo = await client.repo(input.repo)
        const comment = await client.json<{ id: number; html_url: string }>(
          ["api", "--method", "POST", `repos/${repo}/issues/${input.number}/comments`, "-f", `body=${input.body}`])

        return { id: comment.id, url: comment.html_url }
      },
    }),

    react: op({
      input: z.object({
        repo: Repo,
        commentId: Num,
        // A PR's conversation comments are issue comments; comments on its diff are review comments.
        kind: z.enum(["issue", "review"]).default("issue"),
        content: z.enum(["+1", "-1", "laugh", "confused", "heart", "hooray", "rocket", "eyes"]),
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
      input: z.object({ repo: Repo, number: Num, reviewers: List.pipe(z.array(z.string().min(1)).min(1)) }),
      output: z.object({ number: z.number().int(), reviewers: z.array(z.string()) }),
      run: async input => {
        await client.run(["pr", "edit", String(input.number), "--repo", await client.repo(input.repo), "--add-reviewer", input.reviewers.join(",")])

        return { number: input.number, reviewers: input.reviewers }
      },
    }),

    readChecks: op({
      input: z.object({
        repo: Repo,
        number: Num,
        // How long to wait for every check to finish; the result says "pending" if they haven't.
        timeoutSec: z.coerce.number().nonnegative().default(1800),
        intervalSec: z.coerce.number().positive().default(15),
        // CI can take a while to report its first check after a push.
        graceSec: z.coerce.number().nonnegative().default(120),
      }),
      output: z.object({ state: z.enum(["pass", "fail", "pending", "none"]), checks: z.array(Check) }),
      run: async input => {
        const repo = await client.repo(input.repo)
        const started = now()
        const elapsed = () => (now() - started) / 1000

        for (;;) {
          const checks = await readChecksOnce(repo, input.number)
          const state = summarise(checks)
          const waiting = state === "pending" || (state === "none" && elapsed() < input.graceSec)
          if (!waiting || elapsed() >= input.timeoutSec) return { state, checks }
          await sleep(input.intervalSec * 1000)
        }
      },
    }),

    // GitHub works out whether a PR merges in the background, so this waits while it says null.
    readPullRequest: op({
      input: z.object({
        repo: Repo,
        number: Num,
        timeoutSec: z.coerce.number().nonnegative().default(60),
        intervalSec: z.coerce.number().positive().default(3),
      }),
      output: PullRequestState,
      run: async input => {
        const repo = await client.repo(input.repo)
        const started = now()

        for (;;) {
          const pr = await client.json<GhPullRequestRest>(["api", `repos/${repo}/pulls/${input.number}`])
          const known = pr.mergeable !== null || pr.state !== "open"
          if (known || (now() - started) / 1000 >= input.timeoutSec) return toPullRequestState(pr)
          await sleep(input.intervalSec * 1000)
        }
      },
    }),

    // sha pins the merge to the commit that was approved or tested; GitHub refuses it if the head has moved since.
    mergePullRequest: op({
      input: z.object({
        repo: Repo,
        number: Num,
        method: z.enum(["squash", "merge", "rebase"]).default("squash"),
        sha: z.string().regex(/^[0-9a-f]{4,40}$/).optional(),
        title: z.string().min(1).optional(),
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
      input: z.object({ repo: Repo, user: z.string().regex(/^[A-Za-z0-9-]+(\[bot\])?$/) }),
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
      input: z.object({ repo: Repo }),
      output: Identity,
      run: async input => {
        await client.repo(input.repo)

        return client.identity()
      },
    }),

    push: op({
      input: z.object({
        repo: Repo,
        // The workspace whose HEAD is pushed.
        path: z.string().min(1),
        // No refspec syntax, so a branch can't name a second destination or a forced update.
        branch: z.string().regex(/^(?![-+])[^\s:^~?*[\\]+$/),
        force: Flag.default(false),
      }),
      output: z.object({
        branch: z.string(),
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

        if (signCommits === "github") {
          const remotes = await sameRepo()
          const post = <T>(method: string, path: string, body: unknown) =>
            withBody(body, file => client.json<T>(["api", "--method", method, `repos/${repo}/${path}`, "--input", file]))
          await pushThroughApi(client, { repo, branch, force: input.force, identity, remotes, path: input.path, git, post })
          await recordPush(remotes)

          return { branch, identity, signCommits }
        }

        // --no-verify, because a pre-push hook in the workspace would run with the token in its env.
        const args = ["push", "--no-verify", url, `HEAD:${ref}`]
        if (input.force) {
          // A URL has no remote-tracking ref for a bare lease to check, so the lease names the sha the remote has now.
          // ls-remote matches patterns by tail, so only the line for exactly this ref counts; none means it must not exist yet.
          const listed = await git("ls-remote", ["ls-remote", url, ref])
          const sha = listed.split("\n").map(line => line.split("\t")).find(([, name]) => name === ref)?.[0] ?? ""
          args.push(`--force-with-lease=${ref}:${sha}`)
        }
        await git("push to", args)
        await recordPush(await sameRepo())

        return { branch, identity, signCommits }
      },
    }),

    // Uploads a folder of images to the month's pre-release, so no branch grows and the images show inline on a PR.
    // With summary, findings and approved, it also writes the PR comment's browser section, each finding above the screenshot it names.
    publishImages: op({
      input: z.object({
        repo: Repo,
        // The folder the images are read from, on this machine.
        dir: z.string().min(1),
        // Prefixed to each file name, "/" turned to "-", so runs and rework rounds never overwrite each other.
        folder: Folder,
        // For `markdown`, the images alone under a heading, for a Flow that lists them without findings; nothing at all when there are no images.
        heading: z.string().min(1).optional(),
        summary: z.string().optional(),
        // A template renders a list as JSON, which a comma split would break, as findings hold commas.
        findings: z.union([z.array(z.string()), z.string().transform(s => z.array(z.string()).parse(JSON.parse(s)))]).optional(),
        approved: Flag.optional(),
      }),
      output: z.object({
        images: z.array(z.object({ name: z.string(), url: z.string() })),
        markdown: z.string(),
        section: z.string(),
        // False once every try has failed: the PR still goes out, and the section says why it has no screenshots.
        uploaded: z.boolean(),
      }),
      run: async input => {
        const names = (await readdir(input.dir).catch(() => [] as string[])).filter(n => IMAGE.test(n)).sort()
        let images: Image[] = []
        let uploaded = true
        if (names.length) {
          for (let attempt = 1; ; attempt++) {
            try {
              images = await uploadToRelease(client, now, input.repo, input.dir, input.folder, names)
              break
            } catch {
              if (attempt >= UPLOAD_TRIES) {
                uploaded = false
                break
              }
              await sleep(5000 * 2 ** (attempt - 1))
            }
          }
        }

        const shown = images.map(i => `**${i.name}**\n\n![${i.name}](${i.url})`).join("\n\n")
        const markdown = shown && input.heading ? `## ${input.heading}\n\n${shown}` : shown

        return { images, markdown, section: browserSection(input, images, uploaded), uploaded }
      },
    }),

    // A review's summary and its line comments, as one Markdown text a builder can act on.
    readReview: op({
      input: z.object({ reviewId: z.string().min(1) }),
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
      input: z.object({
        repo: Repo,
        state: z.enum(["open", "closed", "merged", "all"]).default("open"),
        head: z.string().optional(),
        base: z.string().optional(),
        label: z.string().optional(),
        limit: z.coerce.number().int().positive().max(200).default(30),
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
  }
}
