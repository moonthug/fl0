import { z } from "zod"
import type { TriggerDef } from "../adapter.ts"
import { Issue, StateType, type IssueComment, type Plan } from "./plan.ts"

// One poll of a trigger: what to fire this time. Triggers poll until FL0-52 brings webhooks.
export type Tick<P> = () => Promise<P[]>

export interface PollOptions {
  onError: (trigger: string, error: unknown) => void
  defaultIntervalSec: number
  log: (line: string) => void
}

const Base = z.object({
  project: z.string().min(1),
  intervalSec: z.coerce.number().positive().optional(),
})

const ReadyConfig = Base.extend({ state: StateType.default("unstarted"), delegate: z.string().min(1).optional() })
const QueueConfig = ReadyConfig.extend({
  concurrency: z.coerce.number().int().positive().default(1),
  intervalSec: z.coerce.number().positive().default(60),
})
const LabelledConfig = Base.extend({ label: z.string().min(1) })

const Comment = z.object({
  id: z.number(),
  body: z.string(),
  author: z.string().nullable(),
  createdAt: z.string(),
  replyTo: z.number().nullable(),
})

export interface RawActivity {
  id: number
  kind: string
  body: string | null
  actorName: string | null
  createdAt: string
  replyToId: number | null
}

// Fires for what joins a set between polls; the first poll only records the baseline.
function arrivals<T>(list: () => Promise<T[]>, id: (item: T) => string | number): Tick<T> {
  let seen: Set<string | number> | undefined
  return async () => {
    const items = await list()
    const fresh = seen ? items.filter(i => !seen!.has(id(i))) : []
    seen = new Set(items.map(id))
    return fresh
  }
}

export const tickers = {
  "issue.ready": (plan: Plan, c: z.infer<typeof ReadyConfig>): Tick<{ issue: Issue }> =>
    arrivals(async () => (await plan.ready(c.project, c.state, c.delegate)).map(issue => ({ issue })), p => p.issue.id),

  "issue.labelled": (plan: Plan, c: z.infer<typeof LabelledConfig>): Tick<{ issue: Issue; label: string }> =>
    arrivals(async () => {
      const project = await plan.project(c.project)
      const issues = await plan.list(c.project, { labelIds: String(project.labelId(c.label)) })
      return issues.map(raw => ({ issue: project.toIssue(raw), label: c.label }))
    }, p => p.issue.id),

  "issue.commented": (plan: Plan, c: z.infer<typeof Base>): Tick<{ issue: Issue; comment: z.infer<typeof Comment> }> => {
    let since: string | undefined
    const seen = new Set<number>()
    return async () => {
      const now = new Date().toISOString()
      if (!since) {
        since = now
        return []
      }
      const project = await plan.project(c.project)
      // A comment bumps its issue's updatedAt; the minute of overlap absorbs clock skew, `seen` the repeats.
      const from = new Date(Date.parse(since) - 60_000).toISOString()
      const issues = await plan.list(c.project, { updatedFrom: from })
      const fired = []
      for (const raw of issues) {
        const page = (await plan.client.call("list_issue_activity", {
          issueId: raw.id, filter: "comments", order: "desc", limit: 50,
        })) as { items: RawActivity[] }
        for (const a of page.items) {
          if (a.kind !== "comment" || a.createdAt < from || seen.has(a.id)) continue
          seen.add(a.id)
          fired.push({
            issue: project.toIssue(raw),
            comment: { id: a.id, body: a.body ?? "", author: a.actorName, createdAt: a.createdAt, replyTo: a.replyToId },
          })
        }
      }
      since = now
      return fired.sort((a, b) => a.comment.createdAt.localeCompare(b.comment.createdAt))
    }
  },

  // Offers the head of the queue on every poll; the Run it starts is expected to move it on.
  "queue.poll": (plan: Plan, c: z.infer<typeof ReadyConfig>): Tick<{ issue: Issue }> => async () => {
    const head = (await plan.ready(c.project, c.state, c.delegate))[0]
    return head ? [{ issue: head }] : []
  },
} satisfies Record<string, (plan: Plan, config: never) => Tick<unknown>>

// Enough of a thread to hold a question and its answer without swamping an agent's prompt.
const MAX_COMMENTS = 30
// A pasted log in one comment must not crowd out the rest of the ticket.
const MAX_COMMENT_CHARS = 2000

function clip(body: string): string {
  if (body.length <= MAX_COMMENT_CHARS) return body
  return `${body.slice(0, MAX_COMMENT_CHARS)}\n\n[… ${body.length - MAX_COMMENT_CHARS} more characters cut]`
}

// The newest comments, oldest first, so a question reads before its answer.
async function comments(plan: Plan, issueId: number): Promise<IssueComment[]> {
  const page = (await plan.client.call("list_issue_activity", {
    issueId, filter: "comments", order: "desc", limit: MAX_COMMENTS,
  })) as { items: RawActivity[] }
  return page.items
    .filter(a => a.kind === "comment")
    .slice(0, MAX_COMMENTS)
    .reverse()
    .map(a => ({ author: a.actorName, body: clip(a.body ?? ""), createdAt: a.createdAt, replyTo: a.replyToId }))
}

// Lists leave out descriptions and comments, so a fired issue is read whole, comments too, before a Run sees it.
export async function detailed<T>(plan: Plan, payload: T): Promise<T> {
  const issue = (payload as { issue?: Issue }).issue
  if (!issue) return payload
  const { project, raw } = await plan.issue(issue.key)

  return { ...payload, issue: { ...project.toIssue(raw), comments: await comments(plan, raw.id) } }
}

function poll<C extends z.ZodType, P extends z.ZodType>(
  name: string,
  config: C,
  payload: P,
  make: (plan: Plan, config: z.infer<C>) => Tick<z.infer<P>>,
  plan: () => Promise<Plan>,
  options: PollOptions,
): TriggerDef<C, P> {
  return {
    config,
    payload,
    watch(raw, fire) {
      const cfg = config.parse(raw) as z.infer<C> & { intervalSec?: number }
      let tick: Tick<z.infer<P>> | undefined
      let planned: Plan | undefined
      let busy = false
      let stopped = false
      const run = async () => {
        // A slow server must not stack polls on top of each other.
        if (busy || stopped) return
        busy = true
        try {
          planned ??= await plan()
          tick ??= make(planned, cfg)
          for (const p of await tick()) {
            const whole = await detailed(planned, p)
            if (!stopped) fire(payload.parse(whole))
          }
        } catch (error) {
          options.onError(name, error)
        } finally {
          busy = false
        }
      }
      void run()
      const timer = setInterval(run, (cfg.intervalSec ?? options.defaultIntervalSec) * 1000)
      return () => {
        stopped = true
        clearInterval(timer)
      }
    },
  }
}

const QueuePayload = z.object({ issue: Issue })

// Keeps up to `concurrency` Runs going on the queue's next ready tickets; a Run's end, or the interval when idle, starts the next look.
function queue(plan: () => Promise<Plan>, options: PollOptions): TriggerDef<typeof QueueConfig, typeof QueuePayload> {
  const name = "issue.queue"
  return {
    config: QueueConfig,
    payload: QueuePayload,
    watch(raw, fire) {
      const cfg = QueueConfig.parse(raw)
      const running = new Set<string>()
      // Tickets this watcher ran that have not left the queue since: they are not picked again until they leave and come back.
      const worked = new Set<string>()
      const logged = new Set<string>()
      let timer: ReturnType<typeof setTimeout> | undefined
      let busy = false
      let again = false
      let stopped = false

      const later = () => {
        clearTimeout(timer)
        if (!stopped) timer = setTimeout(look, cfg.intervalSec * 1000)
      }
      const look = async (): Promise<void> => {
        // A Run ending mid-look asks for one more look instead of stacking two.
        if (busy) return void (again = true)
        if (stopped) return
        busy = true
        again = false
        clearTimeout(timer)
        let failed = false
        try {
          const planned = await plan()
          const ready = await planned.ready(cfg.project, cfg.state, cfg.delegate)
          // A ticket out of the ready list has left the queue, so its return is new work; a blocked or parked one counts as left too.
          const present = new Set(ready.map(i => i.key))
          for (const key of worked) {
            if (present.has(key) || running.has(key)) continue
            worked.delete(key)
            logged.delete(key)
          }
          for (const issue of ready) {
            if (stopped || running.size >= cfg.concurrency) break
            if (running.has(issue.key)) continue
            if (worked.has(issue.key)) {
              if (!logged.has(issue.key)) options.log(`${name}: ${issue.key} is still in ${cfg.state} after its run ended; not picking it again`)
              logged.add(issue.key)
              continue
            }
            const whole = QueuePayload.parse(await detailed(planned, { issue }))
            if (stopped) break
            const done = fire(whole)
            if (!done) continue
            worked.add(issue.key)
            running.add(issue.key)
            void done.catch(() => {}).finally(() => {
              running.delete(issue.key)
              void look()
            })
          }
        } catch (error) {
          failed = true
          options.onError(name, error)
        } finally {
          busy = false
        }
        if (again && !failed) return look()
        // With room for more Runs, an empty queue is looked at again on the interval.
        if (failed || running.size < cfg.concurrency) later()
      }

      void look()
      return () => {
        stopped = true
        clearTimeout(timer)
      }
    },
  }
}

export function itsaplanTriggers(plan: () => Promise<Plan>, options: PollOptions) {
  return {
    "issue.ready": poll("issue.ready", ReadyConfig, z.object({ issue: Issue }), tickers["issue.ready"], plan, options),
    "issue.labelled": poll(
      "issue.labelled", LabelledConfig, z.object({ issue: Issue, label: z.string() }), tickers["issue.labelled"], plan, options,
    ),
    "issue.commented": poll(
      "issue.commented", Base, z.object({ issue: Issue, comment: Comment }), tickers["issue.commented"], plan, options,
    ),
    "issue.queue": queue(plan, options),
    "queue.poll": poll("queue.poll", ReadyConfig, z.object({ issue: Issue }), tickers["queue.poll"], plan, options),
  }
}
