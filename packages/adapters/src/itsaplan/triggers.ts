import { fieldHelp } from "@fl0/graph"
import { z } from "zod"
import { NOT_STARTED, processMemory, type QueueHold, type QueuedTicket, type SkipReason, type TriggerDef, type TriggerMemory, type TriggerQueue } from "../adapter.ts"
import { Issue, REVIEW_COLUMN, StateType, type IssueComment, type Plan, type Project, type RawIssue, type Stacked, type StacksOn } from "./plan.ts"

// One poll of a trigger: what to fire this time. Triggers poll until FL0-52 brings webhooks.
export type Tick<P> = () => Promise<P[]>

export interface PollOptions {
  onError: (trigger: string, error: unknown) => void
  defaultIntervalSec: number
  log: (line: string) => void
  // The page of a ticket on its board, with {key} where its key goes; left out, a queue's tickets have no url.
  ticketUrl?: () => string | undefined
}

const Base = z.object({
  project: z.string().min(1).meta(fieldHelp(["The key of the project to watch, such as `PROJ`."], ["PROJ"])),
  intervalSec: z.coerce.number().positive().optional().meta(fieldHelp(["Seconds between looks at the project. Left out, the server's poll interval, `30` unless set."], [30])),
})

const ReadyConfig = Base.extend({
  state: StateType.default("unstarted").meta(fieldHelp(["The kind of column a ticket must be in to count as ready. Defaults to `unstarted`."])),
  delegate: z.string().min(1).optional().meta(fieldHelp(["Only tickets delegated to this member, by username, such as the bot user fl0 acts as: `build-bot`. Left out, any ticket."], ["build-bot"])),
  type: z.string().min(1).optional().meta(fieldHelp(["Only tickets of this type, by name, such as `Bug`. Left out, every type."], ["Bug"])),
  exceptType: z.string().min(1).optional().meta(fieldHelp(["Leaves out tickets of this type, by name, such as `Research` for work another Flow takes. Left out, none."], ["Research"])),
})
// The queue triggers can take a ticket that stacks on its blocker's open PR, so they say which column means in review.
const StackConfig = ReadyConfig.extend({
  reviewColumn: z.string().min(1).default(REVIEW_COLUMN).meta(fieldHelp([`The column, by name, a blocker must be in for a ticket to be built on its open PR instead of waiting. Defaults to \`${REVIEW_COLUMN}\`.`], ["Code review"])),
})
const QueueConfig = StackConfig.extend({
  concurrency: z.coerce.number().int().positive().default(1).meta(fieldHelp(["How many runs may work the queue at once, each on its own ticket. Defaults to `1`."])),
  intervalSec: z.coerce.number().positive().default(60).meta(fieldHelp(["Seconds between looks at an idle queue; a run ending looks at once. Defaults to `60`."])),
})
const LabelledConfig = Base.extend({ label: z.string().min(1).meta(fieldHelp(["A run starts each time a ticket gets this label, such as `ready`."], ["ready"])) })
const CreatedConfig = Base.extend({
  label: z.string().min(1).optional().meta(fieldHelp(["Only tickets created with this label, such as `bug`. Left out, every new ticket."], ["bug"])),
})
const MovedConfig = Base.extend({
  state: StateType.optional().meta(fieldHelp(["A run starts each time a ticket enters a column of this kind, such as `completed`. Give this or column."])),
  column: z.string().min(1).optional().meta(fieldHelp(["A run starts each time a ticket enters this column, by name, such as `In Review`. Give this or state."], ["In Review"])),
}).refine(c => Boolean(c.state) !== Boolean(c.column), "give state or column, not both")
const Role = z.enum(["assignee", "delegate"])
const AssignedConfig = Base.extend({
  role: Role.default("assignee").meta(fieldHelp(["`assignee` (the default) for the person a ticket is assigned to; `delegate` for the agent it is handed to."])),
  to: z.string().min(1).optional().meta(fieldHelp(["Only when it goes to this member, by username or name, such as `build-bot`. Left out, anyone."], ["build-bot"])),
})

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

// Fires for what joins a set between polls; the first poll ever only records the baseline.
// The set is kept in the trigger's memory, so what joined while nothing watched fires on the next start.
function arrivals<T>(list: () => Promise<T[]>, id: (item: T) => string | number, memory: TriggerMemory = processMemory()): Tick<T> {
  return async () => {
    const items = await list()
    const present = new Set(items.map(i => String(id(i))))
    const fresh = memory.primed() ? items.filter(i => !memory.has(String(id(i)))) : []
    // What has left is forgotten, so its return counts as an arrival.
    memory.forget(memory.keys().filter(key => !present.has(key)))
    memory.add([...present])

    return fresh
  }
}

// A ticket's state for a trigger that fires on a change to it: undefined before it is known.
type Watched<V> = { raw: RawIssue; before: V | undefined; after: V; isNew: boolean }

// Reads the whole project once for a baseline, then only the tickets updated since the last look, and hands over each one whose value changed.
// A ticket missing from the baseline counts as new only if it was created after the watch began, so a project past one page doesn't fire old tickets.
function changes<V>(plan: Plan, projectKey: string, value: (raw: RawIssue, project: Project) => V): () => Promise<{ project: Project; changed: Watched<V>[] }> {
  const known = new Map<number, V>()
  let since: string | undefined

  return async () => {
    const now = new Date().toISOString()
    const project = await plan.project(projectKey)
    if (!since) {
      for (const raw of await plan.list(projectKey, {})) known.set(raw.id, value(raw, project))
      since = now

      return { project, changed: [] }
    }
    // The minute of overlap absorbs clock skew; an unchanged value is not a change, so repeats fire nothing.
    const from = new Date(Date.parse(since) - 60_000).toISOString()
    const started = since
    const changed: Watched<V>[] = []
    for (const raw of await plan.list(projectKey, { updatedFrom: from })) {
      if (raw.archived) continue
      const after = value(raw, project)
      const before = known.get(raw.id)
      known.set(raw.id, after)
      const isNew = before === undefined && raw.createdAt >= started
      if (before === undefined && !isNew) continue
      if (before !== after) changed.push({ raw, before, after, isNew })
    }
    since = now

    return { project, changed: changed.sort((a, b) => a.raw.updatedAt.localeCompare(b.raw.updatedAt)) }
  }
}

// A queue's payload: the ticket, and the blocker's branch and PR when it stacks on one, so its Run builds on that branch.
const StackOf = z.object({
  key: z.string().describe("The blocker in review this ticket is built on, such as `PROJ-15`."),
  pr: z.number().int().describe("The blocker's open PR."),
  branch: z.string().describe("The blocker's branch, such as `fl0/proj-15`: build from it and open the PR against it."),
})
const QueuePayload = z.object({ issue: Issue, stacksOn: StackOf.optional() })
type Queued = z.infer<typeof QueuePayload>

const queued = (issue: Issue, stacks: Map<number, StacksOn>): Queued => {
  const on = stacks.get(issue.id)
  return on ? { issue, stacksOn: { key: on.key, pr: on.pr, branch: on.branch } } : { issue }
}

export const tickers = {
  "issue.ready": (plan: Plan, c: z.infer<typeof ReadyConfig>, memory?: TriggerMemory): Tick<{ issue: Issue }> =>
    arrivals(async () => (await plan.ready(c.project, c.state, c.delegate, c.type, c.exceptType)).map(issue => ({ issue })), p => p.issue.id, memory),

  "issue.labelled": (plan: Plan, c: z.infer<typeof LabelledConfig>, memory?: TriggerMemory): Tick<{ issue: Issue; label: string }> =>
    arrivals(async () => {
      const project = await plan.project(c.project)
      const issues = await plan.list(c.project, { labelIds: String(project.labelId(c.label)) })
      return issues.map(raw => ({ issue: project.toIssue(raw), label: c.label }))
    }, p => p.issue.id, memory),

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

  "issue.created": (plan: Plan, c: z.infer<typeof CreatedConfig>): Tick<{ issue: Issue }> => {
    const look = changes(plan, c.project, () => true)

    return async () => {
      const { project, changed } = await look()
      const labelId = c.label ? project.labelId(c.label) : undefined

      return changed
        .filter(w => w.isNew && (labelId === undefined || w.raw.labelIds.includes(labelId)))
        .map(w => ({ issue: project.toIssue(w.raw) }))
    }
  },

  "issue.moved": (plan: Plan, c: z.infer<typeof MovedConfig>): Tick<{ issue: Issue }> => {
    let target: Set<number> | undefined
    const look = changes(plan, c.project, (raw, project) => {
      target ??= new Set(c.column ? [project.columnNamed(c.column).id] : project.columnsOf(c.state!))

      return target.has(raw.columnId)
    })

    return async () => {
      const { project, changed } = await look()

      return changed.filter(w => w.after).map(w => ({ issue: project.toIssue(w.raw) }))
    }
  },

  "issue.assigned": (plan: Plan, c: z.infer<typeof AssignedConfig>): Tick<{ issue: Issue; member: string; role: z.infer<typeof Role> }> => {
    const field = c.role === "delegate" ? "delegateUserId" : "assigneeUserId"
    const look = changes(plan, c.project, raw => raw[field] ?? null)

    return async () => {
      const { project, changed } = await look()
      const wanted = c.to ? project.memberId(c.to) : undefined

      return changed
        .filter(w => w.after !== null && (wanted === undefined || w.after === wanted))
        .map(w => ({ issue: project.toIssue(w.raw), member: project.memberName(w.after!) ?? w.after!, role: c.role }))
    }
  },

  // Offers the head of the queue on every poll; the Run it starts is expected to move it on.
  "queue.poll": (plan: Plan, c: z.infer<typeof StackConfig>): Tick<Queued> => async () => {
    const { ready, stacks } = await plan.readyWithStacks(c.project, c.state, c.delegate, c.type, c.reviewColumn, c.exceptType)
    return ready[0] ? [queued(ready[0], stacks)] : []
  },
} satisfies Record<string, (plan: Plan, config: never, memory?: TriggerMemory) => Tick<unknown>>

// Enough of a thread to hold a question and its answer without swamping an agent's prompt.
const MAX_COMMENTS = 30
// A pasted log in one comment must not crowd out the rest of the ticket.
const MAX_COMMENT_CHARS = 2000

function clip(body: string): string {
  if (body.length <= MAX_COMMENT_CHARS) return body
  return `${body.slice(0, MAX_COMMENT_CHARS)}\n\n[… ${body.length - MAX_COMMENT_CHARS} more characters cut]`
}

// The newest comments, oldest first, so a question reads before its answer.
export async function comments(plan: Plan, issueId: number): Promise<IssueComment[]> {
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
  make: (plan: Plan, config: z.infer<C>, memory?: TriggerMemory) => Tick<z.infer<P>>,
  plan: () => Promise<Plan>,
  options: PollOptions,
): TriggerDef<C, P> {
  return {
    config,
    payload,
    watch(raw, fire, memory) {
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
          tick ??= make(planned, cfg, memory)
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

const TicketRead = Issue.describe("The ticket, read whole with its newest comments, as the other issue triggers give it.")
const IssuePayload = z.object({ issue: TicketRead })

async function readyTellingSkips(plan: Plan, cfg: z.infer<typeof StackConfig>, skipped: (ticket: string, reason: SkipReason) => void): Promise<Stacked> {
  const { ready, skipped: left, stacks, unread } = await plan.readyWithSkips(cfg.project, cfg.state, cfg.delegate, cfg.type, cfg.reviewColumn, cfg.exceptType)
  for (const { issue, reason } of left) skipped(issue.key, reason)

  return { ready, stacks, unread }
}

// The tickets a queue's Runs are working, by the memory its replacements are handed, and the trigger now watching.
const inFlight = new WeakMap<TriggerMemory, { running: Set<string>; wake?: () => Promise<void> }>()

// Keeps up to `concurrency` Runs going on the queue's next ready tickets; a Run's end, or the interval when idle, starts the next look.
function queue(plan: () => Promise<Plan>, options: PollOptions): TriggerDef<typeof QueueConfig, typeof QueuePayload> {
  const name = "issue.queue"
  return {
    config: QueueConfig,
    payload: QueuePayload,
    carryMemory: true,
    watch(raw, fire, memory = processMemory()) {
      const cfg = QueueConfig.parse(raw)
      // Shared with the trigger this one replaces, so its Runs still count toward concurrency and their ends wake this one.
      const going = inFlight.get(memory) ?? { running: new Set<string>() }
      inFlight.set(memory, going)
      const running = going.running
      // Tickets this watcher ran that have not left the queue since: they are not picked again until they leave and come back.
      const worked = memory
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
          const { ready, stacks, unread } = memory?.skipped ? await readyTellingSkips(planned, cfg, memory.skipped.bind(memory)) : await planned.readyWithStacks(cfg.project, cfg.state, cfg.delegate, cfg.type, cfg.reviewColumn, cfg.exceptType)
          // A ticket out of the ready list has left the queue, so its return is new work; a blocked or parked one counts as left too, but not one held only by a failed read.
          const present = new Set(ready.map(i => i.key))
          for (const key of worked.keys()) {
            if (present.has(key) || unread.has(key) || running.has(key)) continue
            worked.forget([key])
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
            const whole = QueuePayload.parse(await detailed(planned, queued(issue, stacks)))
            if (stopped) break
            const done = fire(whole)
            if (!done) continue
            worked.add([issue.key])
            running.add(issue.key)
            // A Run handed back unstarted didn't work the ticket, so the next look may pick it again.
            void done.then(end => end === NOT_STARTED && worked.forget([issue.key]), () => {}).finally(() => {
              running.delete(issue.key)
              void going.wake?.()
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

      going.wake = look
      void look()
      return () => {
        stopped = true
        clearTimeout(timer)
        if (going.wake === look) going.wake = undefined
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
    "issue.created": poll("issue.created", CreatedConfig, IssuePayload, tickers["issue.created"], plan, options),
    "issue.moved": poll("issue.moved", MovedConfig, IssuePayload, tickers["issue.moved"], plan, options),
    "issue.assigned": poll(
      "issue.assigned", AssignedConfig,
      z.object({
        issue: TicketRead,
        member: z.string().describe("Who it went to, by username, else name."),
        role: Role.describe("Whether they are its assignee or its delegate."),
      }),
      tickers["issue.assigned"], plan, options,
    ),
    "issue.queue": { ...queue(plan, options), queue: readQueue(plan, QueueConfig, options) },
    "queue.poll": { ...poll("queue.poll", StackConfig, QueuePayload, tickers["queue.poll"], plan, options), queue: readQueue(plan, StackConfig, options) },
  }
}

// A skip reason's key back to what holds the ticket: blocked:K1,K2 by those, bare blocked by ones not read, label:x by that label.
function holdOf(reason: SkipReason, url: (key: string) => string | undefined): QueueHold {
  if (reason.key.startsWith("label:")) return { kind: "label", label: reason.key.slice("label:".length) }
  const by = reason.key.startsWith("blocked:") ? reason.key.slice("blocked:".length).split(",").filter(Boolean) : []

  return { kind: "blocked", by: by.map(key => ({ key, ...withUrl(key, url) })) }
}

const withUrl = (key: string, url: (key: string) => string | undefined) => {
  const href = url(key)
  return href === undefined ? {} : { url: href }
}

// The queue as the watcher reads it, through the adapter's one Plan, so the blockers it keeps stay warm between reads.
function readQueue(plan: () => Promise<Plan>, config: z.ZodType<z.infer<typeof StackConfig>>, options: PollOptions): (raw: unknown) => Promise<TriggerQueue> {
  return async raw => {
    const cfg = config.parse(raw)
    const template = options.ticketUrl?.()
    const url = (key: string) => template?.replaceAll("{key}", encodeURIComponent(key))
    const { ready, skipped, stacks } = await (await plan()).readyWithSkips(cfg.project, cfg.state, cfg.delegate, cfg.type, cfg.reviewColumn, cfg.exceptType)
    const ticket = (issue: Issue): QueuedTicket => ({ key: issue.key, title: issue.title, ...withUrl(issue.key, url) })
    const stacked = (issue: Issue): QueuedTicket => {
      const on = stacks.get(issue.id)
      return on ? { ...ticket(issue), stacksOn: { key: on.key, ...withUrl(on.key, url), pr: on.pr, prUrl: on.prUrl } } : ticket(issue)
    }

    return { ready: ready.map(stacked), skipped: skipped.map(({ issue, reason }) => ({ ...ticket(issue), hold: holdOf(reason, url) })) }
  }
}
