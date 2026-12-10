import { z } from "zod"
import type { OpDef } from "../adapter.ts"
import type { GithubClient } from "./client.ts"
import { GhError } from "./gh.ts"

// Store node args arrive as strings, so numbers and flags accept their string forms too.
const Num = z.coerce.number().int().positive()
const Flag = z.union([z.boolean(), z.stringbool()])
const Repo = z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional()
const List = z.union([z.array(z.string()), z.string().transform(s => s.split(",").map(x => x.trim()).filter(Boolean))])

const op = <I extends z.ZodType, O extends z.ZodType>(def: OpDef<I, O>) => def

// Branches push never writes to, whatever the repo's default branch is.
const PROTECTED = new Set(["main", "master"])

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

const PR_FIELDS = "number,title,url,headRefName,baseRefName,state,isDraft,author"

const toPullRequest = (pr: GhPullRequest): z.infer<typeof PullRequest> => ({
  number: pr.number, title: pr.title, url: pr.url, head: pr.headRefName, base: pr.baseRefName,
  state: pr.state, draft: pr.isDraft, author: pr.author?.login ?? "",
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

    push: op({
      input: z.object({
        repo: Repo,
        // The workspace whose HEAD is pushed.
        path: z.string().min(1),
        branch: z.string().min(1),
        force: Flag.default(false),
      }),
      output: z.object({
        branch: z.string(),
        // name and email suit `git -c user.name/user.email`; author is the same as one `name <email>` string.
        identity: z.object({ name: z.string(), email: z.string(), author: z.string() }),
      }),
      run: async input => {
        const repo = await client.repo(input.repo)
        const branch = input.branch.replace(/^refs\/heads\//, "")
        // The App may get past branch protection a person's login would hit, so this op never writes to the main line.
        if (PROTECTED.has(branch)) throw new Error(`github: push won't write to ${branch}`)
        const view = await client.json<{ defaultBranchRef?: { name?: string } }>(["repo", "view", repo, "--json", "defaultBranchRef"])
        if (branch === view.defaultBranchRef?.name) throw new Error(`github: push won't write to ${branch}, the default branch of ${repo}`)
        const { token, identity } = await client.gitAuth(repo)
        const basic = Buffer.from(`x-access-token:${token}`).toString("base64")
        const url = `https://github.com/${repo}.git`
        const ref = `refs/heads/${branch}`
        // The token rides in a one-off header in git's env only, so it never reaches argv, .git/config or a remote.
        // Rules mapping the URL to itself are the longest match, so a person's insteadOf can't send the push over their own login.
        const env = {
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_COUNT: "3",
          GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
          GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
          GIT_CONFIG_KEY_1: `url.${url}.insteadOf`,
          GIT_CONFIG_VALUE_1: url,
          GIT_CONFIG_KEY_2: `url.${url}.pushInsteadOf`,
          GIT_CONFIG_VALUE_2: url,
        }
        const git = async (what: string, args: string[]) => {
          const result = await client.git(["-C", input.path, "-c", "credential.helper=", ...args], env)
          if (result.exitCode !== 0) {
            const said = (result.stderr || result.stdout).replaceAll(token, "***").replaceAll(basic, "***").trim().slice(-500)
            throw new Error(`github: git ${what} ${repo} ${branch} exited ${result.exitCode}: ${said}`)
          }

          return result.stdout
        }

        // The URL carries no credentials, and an empty credential.helper stops a stored login being used instead.
        const args = ["push", url, `HEAD:${ref}`]
        if (input.force) {
          // A URL has no remote-tracking ref for a bare lease to check, so the lease names the sha the remote has now.
          const sha = (await git("ls-remote", ["ls-remote", url, ref])).split(/\s/)[0] ?? ""
          args.push(`--force-with-lease=${ref}:${sha}`)
        }
        await git("push to", args)

        return { branch, identity: { ...identity, author: `${identity.name} <${identity.email}>` } }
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
