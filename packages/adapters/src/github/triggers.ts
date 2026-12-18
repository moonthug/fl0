import { fieldHelp } from "@fl0/graph"
import { z } from "zod"
import type { TriggerDef, TriggerMemory } from "../adapter.ts"
import type { GithubClient } from "./client.ts"
import { poll, type PollOptions, type Sighting } from "./poll.ts"

const Repo = z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional()
  .meta(fieldHelp(["The GitHub repo to watch, as owner/name, such as `acme/widgets`.", "Left out, the server's own: `FL0_GITHUB_REPO`, or the origin remote of the folder fl0 runs in."], ["acme/widgets"]))
// A trigger node's config is strings, so flags and lists accept their string forms too.
const Flag = z.union([z.boolean(), z.stringbool()])
const ReviewStates = z.enum(["APPROVED", "CHANGES_REQUESTED", "COMMENTED"])
const csv = (s: string) => s.split(",").map(x => x.trim()).filter(Boolean)

const trigger = <C extends z.ZodType, P extends z.ZodType>(def: TriggerDef<C, P>) => def

export const COMMANDS = ["change", "ticket", "no"] as const

// A PR comment that starts with one of these prefixes is an instruction to the Flow, e.g. "change: rename it".
export function parseCommand(body: string): { command: (typeof COMMANDS)[number]; text: string } | undefined {
  const match = /^\s*(change|ticket|no):\s*([\s\S]*)$/i.exec(body)

  return match ? { command: match[1]!.toLowerCase() as (typeof COMMANDS)[number], text: match[2]!.trim() } : undefined
}

type GhComment = { id: number; html_url: string; body: string; user: { login: string } | null; created_at: string; issue_url?: string; pull_request_url?: string }
type GhOpenPr = {
  number: number; url: string; headRefName: string; headRefOid: string
  reviews: { id: string; author: { login: string } | null; state: string; body: string; submittedAt: string; commit?: { oid: string } | null }[]
  statusCheckRollup: { __typename: string; name?: string; context?: string; conclusion?: string; state?: string; detailsUrl?: string; targetUrl?: string }[]
}

type GhPr = {
  number: number; url: string; title: string; body?: string | null; headRefName: string; baseRefName: string; headRefOid: string
  isDraft: boolean; state: string; author: { login: string } | null
  mergeCommit: { oid: string } | null; mergedBy: { login: string } | null
}
const PR_FIELDS = "number,url,title,body,headRefName,baseRefName,headRefOid,isDraft,state,author,mergeCommit,mergedBy"
const Base = z.string().min(1).optional().meta(fieldHelp(["Only pull requests into this branch, such as `main`. Left out, any branch."], ["main"]))
const PrPayload = {
  number: z.number().int().describe("The pull request's number."),
  url: z.string().describe("The pull request's page on GitHub."),
  title: z.string().describe("The pull request's title."),
  body: z.string().describe("The pull request's description, as Markdown; empty when it has none."),
  head: z.string().describe("The branch it merges from."),
  base: z.string().describe("The branch it merges into."),
  author: z.string().describe("Who opened it, by GitHub login."),
}
const prPayload = (pr: GhPr) => ({
  number: pr.number, url: pr.url, title: pr.title, body: pr.body ?? "", head: pr.headRefName, base: pr.baseRefName, author: pr.author?.login ?? "",
})

const FAILED = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ERROR", "STARTUP_FAILURE", "ACTION_REQUIRED"])

export function githubTriggers(client: GithubClient, pollOptions: PollOptions) {
  const openPrs = (repo: string) => client.json<GhOpenPr[]>([
    "pr", "list", "--repo", repo, "--state", "open", "--limit", "100",
    "--json", "number,url,headRefName,headRefOid,reviews,statusCheckRollup",
  ])

  // Sorted by last update, so a long-open pull request that just closed is in the newest 100.
  const prs = (repo: string, state: "open" | "closed" | "merged", base?: string) => client.json<GhPr[]>([
    "pr", "list", "--repo", repo, "--state", state, "--limit", "100", "--search", "sort:updated-desc",
    ...(base ? ["--base", base] : []), "--json", PR_FIELDS,
  ])

  const watch = <P>(look: () => Promise<Sighting<P>[]>, fire: (payload: P) => Promise<unknown> | undefined, memory?: TriggerMemory) =>
    poll(look, fire, pollOptions, memory)

  return {
    "issue.labelled": trigger({
      config: z.object({ repo: Repo, label: z.string().min(1).meta(fieldHelp(["A run starts each time this label is added to an issue or pull request, such as `ready`."], ["ready"])) }),
      payload: z.object({
        issue: z.object({ number: z.number().int(), title: z.string(), url: z.string(), isPullRequest: z.boolean() }),
        label: z.string(),
        actor: z.string(),
      }),
      watch: (config, fire, memory) => watch(async () => {
        const events = await client.json<{
          id: number; event: string; label?: { name: string }; actor: { login: string } | null
          issue: { number: number; title: string; html_url: string; pull_request?: unknown }
        }[]>(["api", `repos/${await client.repo(config.repo)}/issues/events?per_page=100`])

        return events
          .filter(e => e.event === "labeled" && e.label?.name === config.label)
          .map(e => ({
            key: String(e.id),
            payload: {
              issue: { number: e.issue.number, title: e.issue.title, url: e.issue.html_url, isPullRequest: Boolean(e.issue.pull_request) },
              label: config.label,
              actor: e.actor?.login ?? "",
            },
          }))
      }, fire, memory),
    }),

    "issue.opened": trigger({
      config: z.object({
        repo: Repo,
        label: z.string().min(1).optional().meta(fieldHelp(["Only issues opened with this label, such as `bug`; one labelled later is `issue.labelled`. Left out, every new issue."], ["bug"])),
      }),
      payload: z.object({
        issue: z.object({ number: z.number().int(), title: z.string(), url: z.string(), isPullRequest: z.boolean() })
          .describe("The new issue: number, title, url, and isPullRequest, always false here."),
        actor: z.string().describe("Who opened it, by GitHub login."),
        body: z.string().describe("The issue's description."),
        labels: z.array(z.string()).describe("The labels it was opened with."),
      }),
      // The label is checked as it fires, not in the look, so an issue first seen without it never fires on getting it.
      watch: (config, fire, memory) => watch(async () => {
        const repo = await client.repo(config.repo)
        const issues = await client.json<{
          number: number; title: string; html_url: string; body: string | null; user: { login: string } | null
          labels: { name: string }[]; pull_request?: unknown
        }[]>(["api", `repos/${repo}/issues?state=open&sort=created&direction=desc&per_page=100`])

        // The issues API lists pull requests too; pr.opened is for those.
        return issues.filter(i => !i.pull_request).map(i => ({
          key: String(i.number),
          payload: {
            issue: { number: i.number, title: i.title, url: i.html_url, isPullRequest: false },
            actor: i.user?.login ?? "",
            body: i.body ?? "",
            labels: i.labels.map(l => l.name),
          },
        }))
      }, p => { if (!config.label || p.labels.includes(config.label)) fire(p) }),
    }),

    "pr.opened": trigger({
      config: z.object({
        repo: Repo,
        base: Base,
        drafts: Flag.default(false).meta(fieldHelp(["`true` starts a run for a draft too; `false` (the default) waits until it is marked ready for review."])),
      }),
      payload: z.object({
        ...PrPayload,
        sha: z.string().describe("The head commit when it was seen."),
        draft: z.boolean().describe("Whether it is still a draft."),
      }),
      // A skipped draft was never seen, so it fires once it is marked ready.
      watch: (config, fire, memory) => watch(async () => (await prs(await client.repo(config.repo), "open", config.base))
        .filter(pr => config.drafts || !pr.isDraft)
        .map(pr => ({ key: String(pr.number), payload: { ...prPayload(pr), sha: pr.headRefOid, draft: pr.isDraft } })), fire, memory),
    }),

    "pr.merged": trigger({
      config: z.object({ repo: Repo, base: Base }),
      payload: z.object({
        ...PrPayload,
        sha: z.string().describe("The commit the merge made on the base branch."),
        mergedBy: z.string().describe("Who merged it, by GitHub login."),
      }),
      watch: (config, fire, memory) => watch(async () => (await prs(await client.repo(config.repo), "merged", config.base))
        .map(pr => ({ key: String(pr.number), payload: { ...prPayload(pr), sha: pr.mergeCommit?.oid ?? "", mergedBy: pr.mergedBy?.login ?? "" } })), fire, memory),
    }),

    "pr.closed": trigger({
      config: z.object({ repo: Repo, base: Base }),
      payload: z.object({ ...PrPayload, sha: z.string().describe("The head commit when it was closed.") }),
      // Closed without merging; a merge is pr.merged.
      watch: (config, fire, memory) => watch(async () => (await prs(await client.repo(config.repo), "closed", config.base))
        .filter(pr => pr.state === "CLOSED")
        .map(pr => ({ key: String(pr.number), payload: { ...prPayload(pr), sha: pr.headRefOid } })), fire, memory),
    }),

    "pr.comment": trigger({
      config: z.object({
        repo: Repo,
        commandsOnly: Flag.default(true).meta(fieldHelp(["`true` (the default) starts a run only for a comment that begins with `change:`, `ticket:` or `no:`; `false` for every new comment on a pull request."])),
      }),
      payload: z.object({
        number: z.number().int(),
        commentId: z.number().int(),
        kind: z.enum(["issue", "review"]),
        author: z.string(),
        body: z.string(),
        command: z.enum(COMMANDS).nullable(),
        text: z.string(),
        url: z.string(),
      }),
      watch: (config, fire, memory) => {
        const since = new Date().toISOString()

        return watch(async () => {
          const repo = await client.repo(config.repo)
          const [conversation, diff] = await Promise.all([
            client.json<GhComment[]>(["api", `repos/${repo}/issues/comments?since=${since}&sort=created&direction=desc&per_page=100`]),
            client.json<GhComment[]>(["api", `repos/${repo}/pulls/comments?since=${since}&sort=created&direction=desc&per_page=100`]),
          ])
          const all = [
            ...conversation.filter(c => c.html_url.includes("/pull/")).map(c => ({ c, kind: "issue" as const })),
            ...diff.map(c => ({ c, kind: "review" as const })),
          ]

          return all.flatMap(({ c, kind }) => {
            const parsed = parseCommand(c.body)
            if (config.commandsOnly && !parsed) return []
            const number = Number(/\/(?:pull|pulls|issues)\/(\d+)/.exec(c.pull_request_url ?? c.issue_url ?? c.html_url)?.[1])

            return [{
              key: `${kind}:${c.id}`,
              payload: {
                number, commentId: c.id, kind, author: c.user?.login ?? "", body: c.body,
                command: parsed?.command ?? null, text: parsed?.text ?? c.body.trim(), url: c.html_url,
              },
            }]
          })
        }, fire, memory)
      },
    }),

    "pr.review": trigger({
      config: z.object({
        repo: Repo,
        states: z.union([z.array(ReviewStates), z.string().transform(csv).pipe(z.array(ReviewStates))]).optional()
          .meta(fieldHelp(["Which reviews start a run, separated by commas: `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`. Left out, every review on an open pull request.", "`APPROVED,CHANGES_REQUESTED`"], ["APPROVED,CHANGES_REQUESTED"])),
      }),
      payload: z.object({
        number: z.number().int(), url: z.string(), head: z.string(),
        reviewId: z.string(), state: z.string(), author: z.string(), body: z.string(),
        // The commit the review was given on, so a Flow can tell an approval of an older push.
        commit: z.string(),
      }),
      watch: (config, fire, memory) => watch(async () => (await openPrs(await client.repo(config.repo))).flatMap(pr => pr.reviews
        .filter(r => !config.states || (config.states as string[]).includes(r.state))
        .map(r => ({
          key: r.id,
          payload: {
            number: pr.number, url: pr.url, head: pr.headRefName, reviewId: r.id, state: r.state, author: r.author?.login ?? "", body: r.body,
            commit: r.commit?.oid ?? "",
          },
        }))), fire, memory),
    }),

    "checks.failed": trigger({
      config: z.object({ repo: Repo }),
      payload: z.object({
        number: z.number().int(), url: z.string(), head: z.string(), sha: z.string(),
        failed: z.array(z.object({ name: z.string(), link: z.string() })),
      }),
      // Fires once per PR head commit, however many of its checks fail.
      watch: (config, fire, memory) => watch(async () => (await openPrs(await client.repo(config.repo))).flatMap(pr => {
        const failed = pr.statusCheckRollup
          .filter(c => FAILED.has(c.conclusion ?? c.state ?? ""))
          .map(c => ({ name: c.name ?? c.context ?? "", link: c.detailsUrl ?? c.targetUrl ?? "" }))

        return failed.length
          ? [{ key: `${pr.number}:${pr.headRefOid}`, payload: { number: pr.number, url: pr.url, head: pr.headRefName, sha: pr.headRefOid, failed } }]
          : []
      }), fire, memory),
    }),

    "main.pushed": trigger({
      config: z.object({ repo: Repo, branch: z.string().min(1).default("main").meta(fieldHelp(["A run starts each time this branch gets a new commit. Defaults to `main`."])) }),
      payload: z.object({ branch: z.string(), sha: z.string(), message: z.string(), url: z.string() }),
      watch: (config, fire, memory) => watch(async () => {
        const repo = await client.repo(config.repo)
        const branch = config.branch ?? "main"
        const tip = await client.json<{ commit: { sha: string; html_url: string; commit: { message: string } } }>(
          ["api", `repos/${repo}/branches/${encodeURIComponent(branch)}`])

        return [{ key: tip.commit.sha, payload: { branch, sha: tip.commit.sha, message: tip.commit.commit.message, url: tip.commit.html_url } }]
      }, fire, memory),
    }),
  }
}
