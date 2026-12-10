import { z } from "zod"
import type { TriggerDef } from "../adapter.ts"
import type { GithubClient } from "./client.ts"
import { poll, type PollOptions, type Sighting } from "./poll.ts"

const Repo = z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional()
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

const FAILED = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ERROR", "STARTUP_FAILURE", "ACTION_REQUIRED"])

export function githubTriggers(client: GithubClient, pollOptions: PollOptions) {
  const openPrs = (repo: string) => client.json<GhOpenPr[]>([
    "pr", "list", "--repo", repo, "--state", "open", "--limit", "100",
    "--json", "number,url,headRefName,headRefOid,reviews,statusCheckRollup",
  ])

  const watch = <P>(look: () => Promise<Sighting<P>[]>, fire: (payload: P) => void) => poll(look, fire, pollOptions)

  return {
    "issue.labelled": trigger({
      config: z.object({ repo: Repo, label: z.string().min(1) }),
      payload: z.object({
        issue: z.object({ number: z.number().int(), title: z.string(), url: z.string(), isPullRequest: z.boolean() }),
        label: z.string(),
        actor: z.string(),
      }),
      watch: (config, fire) => watch(async () => {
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
      }, fire),
    }),

    "pr.comment": trigger({
      config: z.object({
        repo: Repo,
        // Fire only for comments that carry a change:, ticket: or no: command.
        commandsOnly: Flag.default(true),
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
      watch: (config, fire) => {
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
        }, fire)
      },
    }),

    "pr.review": trigger({
      config: z.object({ repo: Repo, states: z.union([z.array(ReviewStates), z.string().transform(csv).pipe(z.array(ReviewStates))]).optional() }),
      payload: z.object({
        number: z.number().int(), url: z.string(), head: z.string(),
        reviewId: z.string(), state: z.string(), author: z.string(), body: z.string(),
        // The commit the review was given on, so a Flow can tell an approval of an older push.
        commit: z.string(),
      }),
      watch: (config, fire) => watch(async () => (await openPrs(await client.repo(config.repo))).flatMap(pr => pr.reviews
        .filter(r => !config.states || (config.states as string[]).includes(r.state))
        .map(r => ({
          key: r.id,
          payload: {
            number: pr.number, url: pr.url, head: pr.headRefName, reviewId: r.id, state: r.state, author: r.author?.login ?? "", body: r.body,
            commit: r.commit?.oid ?? "",
          },
        }))), fire),
    }),

    "checks.failed": trigger({
      config: z.object({ repo: Repo }),
      payload: z.object({
        number: z.number().int(), url: z.string(), head: z.string(), sha: z.string(),
        failed: z.array(z.object({ name: z.string(), link: z.string() })),
      }),
      // Fires once per PR head commit, however many of its checks fail.
      watch: (config, fire) => watch(async () => (await openPrs(await client.repo(config.repo))).flatMap(pr => {
        const failed = pr.statusCheckRollup
          .filter(c => FAILED.has(c.conclusion ?? c.state ?? ""))
          .map(c => ({ name: c.name ?? c.context ?? "", link: c.detailsUrl ?? c.targetUrl ?? "" }))

        return failed.length
          ? [{ key: `${pr.number}:${pr.headRefOid}`, payload: { number: pr.number, url: pr.url, head: pr.headRefName, sha: pr.headRefOid, failed } }]
          : []
      }), fire),
    }),

    "main.pushed": trigger({
      config: z.object({ repo: Repo, branch: z.string().min(1).default("main") }),
      payload: z.object({ branch: z.string(), sha: z.string(), message: z.string(), url: z.string() }),
      watch: (config, fire) => watch(async () => {
        const repo = await client.repo(config.repo)
        const branch = config.branch ?? "main"
        const tip = await client.json<{ commit: { sha: string; html_url: string; commit: { message: string } } }>(
          ["api", `repos/${repo}/branches/${encodeURIComponent(branch)}`])

        return [{ key: tip.commit.sha, payload: { branch, sha: tip.commit.sha, message: tip.commit.commit.message, url: tip.commit.html_url } }]
      }, fire),
    }),
  }
}
