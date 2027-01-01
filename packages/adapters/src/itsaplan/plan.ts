import { z } from "zod"
import { withoutMarkers } from "../idempotency.ts"
import type { SkipReason } from "../adapter.ts"
import type { PlanClient } from "./client.ts"

export const StateType = z.enum(["backlog", "unstarted", "started", "completed", "canceled"])
export type StateType = z.infer<typeof StateType>

export const Priority = z.enum(["urgent", "high", "medium", "low"])

export const InitiativeStatus = z.enum(["proposed", "planned", "active", "completed", "canceled"])
export type InitiativeStatus = z.infer<typeof InitiativeStatus>

// The fields fl0 reads from list_initiatives, get_initiative and create_initiative.
export interface RawInitiative {
  id: number
  title: string
  description?: string | null
  status: InitiativeStatus
}

export const IssueComment = z.object({
  author: z.string().nullable(),
  body: z.string(),
  createdAt: z.string(),
  replyTo: z.number().nullable(),
})
export type IssueComment = z.infer<typeof IssueComment>

export const Issue = z.object({
  id: z.number(),
  key: z.string(),
  project: z.string(),
  number: z.number(),
  title: z.string(),
  description: z.string().optional(),
  priority: Priority.nullable(),
  state: StateType,
  column: z.string(),
  labels: z.array(z.string()),
  // The issue type's name and the parent's key, when the board has them: enough to tell a milestone or a subtask from a list.
  type: z.string().optional(),
  parent: z.string().optional(),
  // The id of the initiative it is in, so a Flow can add more tickets to the same one.
  initiative: z.number().optional(),
  // The agent the issue is handed to, by username (else name), so a Flow can tell a bot's tickets from a person's.
  delegate: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  // When it entered its completed column, which a later comment or edit doesn't move; left out while it is open.
  completedAt: z.string().optional(),
  // Only an issue read whole has its comments; lists leave them out to stay one call.
  comments: z.array(IssueComment).optional(),
})
export type Issue = z.infer<typeof Issue>

// The fields fl0 reads from list_issues, get_issue and get_issue_by_number.
export interface RawIssue {
  id: number
  sequenceNumber: number
  identifier: string
  title: string
  description?: string | null
  priority: string | null
  columnId: number
  labelIds: number[]
  typeId?: number | null
  parent?: { identifier: string } | null
  assigneeUserId?: string | null
  delegateUserId?: string | null
  archived?: boolean
  // A list names the initiative by id and says archived; one issue read alone gives the initiative whole and archivedAt.
  archivedAt?: string | null
  initiativeId?: number | null
  initiative?: { id: number; title: string; status: InitiativeStatus } | null
  createdAt: string
  updatedAt: string
  // When it last entered a completed column; null while open.
  completedAt?: string | null
}

interface RawProject {
  project: { id: number; key: string }
  columns: { id: number; name: string; stateType: StateType; position: number }[]
  labels: { id: number; name: string }[]
  issueTypes: { id: number; name: string; isDefault: boolean }[]
  assignees?: { userId: string; name: string; username?: string | null }[]
}

// Labels that keep an issue out of the queue even when its column is ready.
export const HOLD_LABELS = ["blocked", "parked"]

const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 }

export function parseKey(key: string): { project: string; number: number } {
  const match = /^(.+)-(\d+)$/.exec(key.trim())
  if (!match) throw new Error(`itsaplan: "${key}" is not an issue key like PROJ-22`)
  return { project: match[1]!, number: Number(match[2]) }
}

// Highest priority first, then oldest; unprioritised issues go last.
export function byQueueOrder(a: Issue, b: Issue): number {
  const rank = (i: Issue) => (i.priority ? PRIORITY_RANK[i.priority]! : 4)
  return rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt) || a.number - b.number
}

export class Project {
  constructor(readonly key: string, private raw: RawProject) {}

  // Several columns can share a stateType; the leftmost one is the canonical column for it.
  column(state: StateType) {
    const column = this.raw.columns.filter(c => c.stateType === state).sort((a, b) => a.position - b.position)[0]
    if (!column) throw new Error(`itsaplan: project ${this.key} has no column with stateType "${state}"`)
    return column
  }

  columnNamed(name: string) {
    const column = this.raw.columns.find(c => c.name.toLowerCase() === name.trim().toLowerCase())
    if (!column) throw new Error(`itsaplan: project ${this.key} has no column "${name}"`)
    return column
  }

  // A column a ticket is still open in: neither completed nor canceled.
  isOpenColumn(columnId: number): boolean {
    const column = this.raw.columns.find(c => c.id === columnId)
    return Boolean(column) && column!.stateType !== "completed" && column!.stateType !== "canceled"
  }

  // itsaplan has no review stateType, so review is a column the queue names.
  isReviewColumn(columnId: number, name: string): boolean {
    return this.raw.columns.find(c => c.id === columnId)?.name.trim().toLowerCase() === name.trim().toLowerCase()
  }

  columnsOf(state: StateType): number[] {
    return this.raw.columns.filter(c => c.stateType === state).map(c => c.id)
  }

  labelId(name: string): number {
    const label = this.raw.labels.find(l => l.name.toLowerCase() === name.trim().toLowerCase())
    if (!label) throw new Error(`itsaplan: project ${this.key} has no label "${name}"`)
    return label.id
  }

  labelName(id: number | undefined): string | undefined {
    return id === undefined ? undefined : this.raw.labels.find(l => l.id === id)?.name
  }

  holdLabelIds(): Set<number> {
    return new Set(this.raw.labels.filter(l => HOLD_LABELS.includes(l.name.toLowerCase())).map(l => l.id))
  }

  memberId(name: string): string {
    const wanted = name.trim().replace(/^@/, "").toLowerCase()
    const member = this.raw.assignees?.find(m => m.username?.toLowerCase() === wanted || m.name.toLowerCase() === wanted)
    if (!member) throw new Error(`itsaplan: project ${this.key} has no member "${name}"`)
    return member.userId
  }

  // A member by username, else name, as Issue.delegate gives them.
  memberName(userId: string): string | undefined {
    const member = this.raw.assignees?.find(m => m.userId === userId)

    return member ? (member.username ?? member.name) : undefined
  }

  typeId(name: string): number {
    const type = this.raw.issueTypes.find(t => t.name.toLowerCase() === name.trim().toLowerCase())
    if (!type) throw new Error(`itsaplan: project ${this.key} has no issue type "${name}"`)
    return type.id
  }

  toIssue(raw: RawIssue): Issue {
    const column = this.raw.columns.find(c => c.id === raw.columnId)
    if (!column) throw new Error(`itsaplan: ${raw.identifier} is in unknown column ${raw.columnId}`)
    const labels = this.raw.labels.filter(l => raw.labelIds.includes(l.id)).map(l => l.name)
    const priority = Priority.safeParse(raw.priority)
    const type = this.raw.issueTypes.find(t => t.id === raw.typeId)?.name
    const initiative = raw.initiative?.id ?? raw.initiativeId
    const delegate = raw.delegateUserId ? this.memberName(raw.delegateUserId) : undefined
    return {
      id: raw.id,
      key: raw.identifier,
      project: this.key,
      number: raw.sequenceNumber,
      title: raw.title,
      // The key a keyed op left is for fl0 to find, not for whoever reads the ticket.
      ...(raw.description && withoutMarkers(raw.description) ? { description: withoutMarkers(raw.description) } : {}),
      priority: priority.success ? priority.data : null,
      state: column.stateType,
      column: column.name,
      labels,
      ...(type ? { type } : {}),
      ...(raw.parent ? { parent: raw.parent.identifier } : {}),
      ...(initiative ? { initiative } : {}),
      ...(delegate ? { delegate } : {}),
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      ...(raw.completedAt ? { completedAt: raw.completedAt } : {}),
    }
  }
}

// Ids are per project, so every lookup goes through get_project once per project key.
// A blocked ticket whose blockers are not known, or not read.
const UNKNOWN_BLOCKER: SkipReason = { key: "blocked", text: "blocked by an open ticket" }
// How long a blocked ticket's blockers are trusted before they are read again.
const BLOCKERS_FRESH_MS = 30 * 60_000
// How long a branch's open PRs are trusted, so one round of polls asks GitHub once rather than once per trigger.
export const PRS_FRESH_MS = 20_000
// The review column a ticket's blocker must be in for the ticket to stack on it, unless the queue names another.
export const REVIEW_COLUMN = "In Review"

// An open PR as the github adapter lists it, enough to tell whether a ticket may stack on it.
export interface OpenPullRequest { number: number; url: string; draft: boolean; base: string }
// The open PRs from a branch; I/O the caller owns, so the adapter can't reach GitHub without it.
export type OpenPullRequests = (head: string) => Promise<OpenPullRequest[]>
// The blocker a ready ticket is built on, its branch and its open PR.
export interface StacksOn { key: string; pr: number; branch: string; prUrl: string }
// What a blocked ticket's blockers make of it: held for a reason, or ready on top of one blocker's PR.
// unread: held only because its blockers or their PRs couldn't be read, so it may still stack.
type Outcome = { reason: SkipReason; unread?: boolean; stacksOn?: undefined } | { stacksOn: StacksOn; reason?: undefined; unread?: undefined }
export type Stacked = { ready: Issue[]; stacks: Map<number, StacksOn>; unread: Set<string> }
type Selection = Stacked & { skipped: { issue: Issue; reason: SkipReason }[] }
// A ticket's blockers as get_issue last gave them; stacked marks one that stacked, so its links are read again before a Run starts on it.
type Kept = { links: RawLink["issue"][]; at: number; stacked: boolean }

export class Plan {
  private projects = new Map<string, Promise<Project>>()

  constructor(readonly client: PlanClient, private readonly openPullRequests?: OpenPullRequests) {}

  project(key: string): Promise<Project> {
    let project = this.projects.get(key)
    if (!project) {
      project = this.client.call("get_project", { projectKey: key }).then(raw => new Project(key, raw as RawProject))
      // A failed lookup is retried next time rather than cached.
      project.catch(() => this.projects.delete(key))
      this.projects.set(key, project)
    }
    return project
  }

  async issue(key: string): Promise<{ project: Project; raw: RawIssue }> {
    const { project, number } = parseKey(key)
    const [p, raw] = await Promise.all([
      this.project(project),
      this.client.call("get_issue_by_number", { projectKey: project, sequenceNumber: number }),
    ])
    return { project: p, raw: raw as RawIssue }
  }

  async list(projectKey: string, filter: Record<string, unknown>): Promise<RawIssue[]> {
    return (await this.client.call("list_issues", { projectKey, limit: 500, ...filter })) as RawIssue[]
  }

  // Every initiative whose title holds this text, across pages.
  async initiatives(projectKey: string, search: string): Promise<RawInitiative[]> {
    const found: RawInitiative[] = []
    for (let page = 1; ; page++) {
      const { items, total } = (await this.client.call("list_initiatives", { projectKey, search, page, pageSize: 100 })) as { items: RawInitiative[]; total: number }
      found.push(...items)
      if (!items.length || found.length >= total) return found
    }
  }

  // Issues in a column of this stateType that nothing open blocks and no hold label parks; with a delegate, only the ones handed to that agent, and with exceptType, none of that type.
  // Nothing stacks here, as these callers can't pass on the branch a stacked ticket must be built on, so no blockers are read.
  async ready(projectKey: string, state: StateType, delegate?: string, type?: string, exceptType?: string): Promise<Issue[]> {
    return (await this.select(projectKey, state, delegate, type, { explain: false, stack: false, exceptType })).ready
  }

  // As ready, with the tickets that stack on a blocker's open PR, and the blocker each builds on, so a Run can start from its branch.
  async readyWithStacks(projectKey: string, state: StateType, delegate?: string, type?: string, reviewColumn?: string, exceptType?: string): Promise<Stacked> {
    const { ready, stacks, unread } = await this.select(projectKey, state, delegate, type, { explain: false, stack: true, reviewColumn, exceptType })
    return { ready, stacks, unread }
  }

  // Each blocked ticket's blockers, read once while it stays blocked and neither it nor they change, so a poll doesn't call get_issue for every one.
  private readonly blockers = new Map<number, Kept>()
  // Each branch's open PRs, kept briefly.
  private readonly prs = new Map<string, { prs: OpenPullRequest[]; at: number }>()
  // When the blockers were last looked at, so the next look asks only what changed since.
  private lookedAt: string | undefined
  // The updatedAt each issue had when the blockers were last looked at, so the minute of overlap doesn't count a change twice.
  private readonly seen = new Map<number, string>()

  // As readyWithStacks, and the tickets it left out, each with why: blocked by which open tickets, or held by a label.
  async readyWithSkips(projectKey: string, state: StateType, delegate?: string, type?: string, reviewColumn?: string, exceptType?: string): Promise<Selection> {
    return this.select(projectKey, state, delegate, type, { explain: true, stack: true, reviewColumn, exceptType })
  }

  // The one rule for a ready ticket; blockers are read to explain a hold or to find a stack, else a blocked ticket is only blocked.
  private async select(projectKey: string, state: StateType, delegate: string | undefined, type: string | undefined, how: { explain: boolean; stack: boolean; reviewColumn?: string; exceptType?: string }): Promise<Selection> {
    const project = await this.project(projectKey)
    const handedTo = delegate ? { delegateUserId: project.memberId(delegate) } : {}
    const [columns, blocked] = await Promise.all([
      Promise.all(project.columnsOf(state).map(columnId => this.list(projectKey, { columnId, ...handedTo }))),
      this.list(projectKey, { blocked: "true" }),
    ])
    const blockedIds = new Set(blocked.map(i => i.id))
    const hold = project.holdLabelIds()
    // A type that isn't the project's fails here, so a misspelt one doesn't quietly match nothing.
    const typeId = type ? project.typeId(type) : undefined
    const exceptTypeId = how.exceptType ? project.typeId(how.exceptType) : undefined
    const mine = columns.flat().filter(raw => !raw.archived && (typeId === undefined || raw.typeId === typeId) && (exceptTypeId === undefined || raw.typeId !== exceptTypeId))
    const stacking = how.stack && this.openPullRequests !== undefined
    const outcomes = how.explain || stacking
      ? await this.blockedOutcomes(project, mine.filter(raw => blockedIds.has(raw.id)), blockedIds, stacking ? how.reviewColumn ?? REVIEW_COLUMN : undefined)
      : new Map<number, Outcome>()

    const ready: Issue[] = []
    const skipped: { issue: Issue; reason: SkipReason }[] = []
    const stacks = new Map<number, StacksOn>()
    const unread = new Set<string>()
    for (const raw of mine) {
      const issue = project.toIssue(raw)
      const label = project.labelName(raw.labelIds.find(l => hold.has(l)))
      const outcome = blockedIds.has(raw.id) ? outcomes.get(raw.id) ?? { reason: UNKNOWN_BLOCKER, unread: stacking } : undefined
      const reason: SkipReason | undefined = outcome?.reason
        ?? (label ? { key: `label:${label.toLowerCase()}`, text: `held by the label ${label}` } : undefined)
      if (outcome?.unread) unread.add(issue.key)
      if (reason) skipped.push({ issue, reason })
      else {
        ready.push(issue)
        if (outcome?.stacksOn) stacks.set(raw.id, outcome.stacksOn)
      }
    }

    return { ready: ready.sort(byQueueOrder), skipped, stacks, unread }
  }

  // Each blocked ticket's outcome from its kept blockers, read afresh when missing; a read that fails is not kept and is tried again next poll, so it never stops the queue.
  // With a review column, the outcome is worked out every time, as the blocker's column and PR can change while the ticket stays blocked.
  private async blockedOutcomes(project: Project, blocked: RawIssue[], blockedIds: Set<number>, reviewColumn: string | undefined): Promise<Map<number, Outcome>> {
    const now = Date.now()
    for (const [id, kept] of this.blockers) if (!blockedIds.has(id) || now - kept.at >= BLOCKERS_FRESH_MS) this.blockers.delete(id)
    if (reviewColumn) await this.forgetChanged(project.key, now)
    await Promise.all(blocked.filter(raw => !this.blockers.has(raw.id)).map(raw => this.readBlockers(raw.id, now)))

    const outcomes = new Map<number, Outcome>()
    await Promise.all(blocked.map(async raw => {
      const kept = this.blockers.get(raw.id)
      if (!kept) return
      const outcome = await this.outcomeOf(project, kept.links, reviewColumn)
      kept.stacked = Boolean(outcome.stacksOn)
      outcomes.set(raw.id, outcome)
    }))

    return outcomes
  }

  // Reads a ticket's blockers into the kept ones; triggers polling together share one read.
  private readonly reading = new Map<number, Promise<void>>()
  private readBlockers(issueId: number, now: number): Promise<void> {
    let read = this.reading.get(issueId)
    if (!read) {
      read = this.client.call("get_issue", { issueId }).then(full => {
        const links = ((full as { links?: RawLink[] }).links ?? []).filter(l => l.kind === "blocks" && l.direction === "inward").map(l => l.issue)
        this.blockers.set(issueId, { links, at: now, stacked: false })
      }, () => {}).finally(() => this.reading.delete(issueId))
      this.reading.set(issueId, read)
    }
    return read
  }

  // Drops kept blockers that may be stale: a ticket that stacked, so its links are read again before a Run starts on it, and any ticket that, or whose blocker, changed since the last look.
  private async forgetChanged(projectKey: string, now: number): Promise<void> {
    const since = this.lookedAt
    this.lookedAt = new Date(now).toISOString()
    for (const [id, kept] of this.blockers) if (kept.stacked) this.blockers.delete(id)
    if (!since || !this.blockers.size) return
    // The minute of overlap absorbs clock skew, as the issue triggers do.
    const changed = await this.list(projectKey, { updatedFrom: new Date(Date.parse(since) - 60_000).toISOString() }).catch(() => undefined)
    if (!changed) return this.blockers.clear()
    const moved = changed.filter(i => this.seen.get(i.id) !== i.updatedAt)
    for (const i of changed) this.seen.set(i.id, i.updatedAt)
    const ids = new Set(moved.map(i => i.id))
    const keys = new Set(moved.map(i => i.identifier))
    for (const [id, kept] of this.blockers) if (ids.has(id) || kept.links.some(l => keys.has(l.identifier))) this.blockers.delete(id)
  }

  // Which open tickets block this one; each blocker is in the key, so a new one is a new reason.
  // With a review column, one open blocker in it with a single open, ready PR that isn't itself stacked lets the ticket stack instead.
  private async outcomeOf(project: Project, links: RawLink["issue"][], reviewColumn: string | undefined): Promise<Outcome> {
    const open = links.filter(l => !l.archived && project.isOpenColumn(l.columnId)).sort((a, b) => a.identifier.localeCompare(b.identifier))
    if (!open.length) return { reason: UNKNOWN_BLOCKER }
    const by = open.map(i => i.identifier)
    const reason = { key: `blocked:${by.join(",")}`, text: `blocked by ${by.map(key => `${key} (open)`).join(", ")}` }
    const only = open.length === 1 ? open[0]! : undefined
    if (!only || !reviewColumn || !project.isReviewColumn(only.columnId, reviewColumn)) return { reason }

    const branch = `fl0/${only.identifier.toLowerCase()}`
    const prs = await this.openPullRequestsFrom(branch)
    if (!prs) return { reason, unread: true }
    const pr = prs.length === 1 ? prs[0]! : undefined
    // A PR into another fl0/ branch is itself stacked, and stacks go one deep.
    const stackable = pr && !pr.draft && !pr.base.startsWith("fl0/")

    return stackable ? { stacksOn: { key: only.identifier, pr: pr.number, branch, prUrl: pr.url } } : { reason }
  }

  // A branch's open PRs, kept for PRS_FRESH_MS; a read that fails gives none and is not kept.
  private async openPullRequestsFrom(branch: string): Promise<OpenPullRequest[] | undefined> {
    const now = Date.now()
    const kept = this.prs.get(branch)
    if (kept && now - kept.at < PRS_FRESH_MS) return kept.prs
    const prs = await this.openPullRequests!(branch).catch(() => undefined)
    if (prs) this.prs.set(branch, { prs, at: now })
    else this.prs.delete(branch)
    return prs
  }
}

// One of an issue's relations as get_issue gives it; a blocker reads as kind blocks, direction inward.
interface RawLink {
  kind: string
  direction: "inward" | "outward"
  issue: { identifier: string; columnId: number; archived?: boolean }
}
