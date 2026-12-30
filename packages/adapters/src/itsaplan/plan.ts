import { z } from "zod"
import { withoutMarkers } from "../idempotency.ts"
import type { SkipReason } from "../adapter.ts"
import type { PlanClient } from "./client.ts"

export const StateType = z.enum(["backlog", "unstarted", "started", "completed", "canceled"])
export type StateType = z.infer<typeof StateType>

export const Priority = z.enum(["urgent", "high", "medium", "low"])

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

  // itsaplan has no review stateType, so review is the column by its name.
  isReviewColumn(columnId: number): boolean {
    return this.raw.columns.find(c => c.id === columnId)?.name.trim().toLowerCase() === "in review"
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
      ...(delegate ? { delegate } : {}),
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      ...(raw.completedAt ? { completedAt: raw.completedAt } : {}),
    }
  }
}

// Ids are per project, so every lookup goes through get_project once per project key.
// How long a blocked ticket's blockers are trusted before they are read again.
// A blocked ticket whose blockers are not known, or not read.
const UNKNOWN_BLOCKER: SkipReason = { key: "blocked", text: "blocked by an open ticket" }
const BLOCKERS_FRESH_MS = 30 * 60_000
// The branch a blocker's PR must go into for a ticket to stack on it, as ADR 0029 has it.
const STACK_BASE = "main"

// An open PR as the github adapter lists it, enough to tell whether a ticket may stack on it.
export interface OpenPullRequest { number: number; url: string; draft: boolean; base: string }
// The open PRs from a branch; I/O the caller owns, so the adapter can't reach GitHub without it.
export type OpenPullRequests = (head: string) => Promise<OpenPullRequest[]>
// The blocker a ready ticket is built on, its branch and its open PR.
export interface StacksOn { key: string; pr: number; branch: string }
// What a blocked ticket's blockers make of it: held for a reason, or ready on top of one blocker's PR.
type Outcome = { reason: SkipReason; stacksOn?: undefined } | { stacksOn: StacksOn; reason?: undefined }
type Selection = { ready: Issue[]; skipped: { issue: Issue; reason: SkipReason }[]; stacks: Map<number, StacksOn> }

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

  // Issues in a column of this stateType that nothing open blocks and no hold label parks; with a delegate, only the ones handed to that agent.
  // A stacked ticket is left out: these callers can't pass on the branch it must be built on.
  async ready(projectKey: string, state: StateType, delegate?: string, type?: string): Promise<Issue[]> {
    const { ready, stacks } = await this.readyWithStacks(projectKey, state, delegate, type)
    return ready.filter(issue => !stacks.has(issue.id))
  }

  // As ready, with the blocker each stacked ticket builds on, so a Run can start from its branch.
  async readyWithStacks(projectKey: string, state: StateType, delegate?: string, type?: string): Promise<{ ready: Issue[]; stacks: Map<number, StacksOn> }> {
    const { ready, stacks } = await this.select(projectKey, state, delegate, type, false)
    return { ready, stacks }
  }

  // Each blocked ticket's reason, read once while it stays blocked, so a poll doesn't call get_issue for every one.
  private readonly blockers = new Map<number, { outcome: Outcome; at: number }>()

  // As ready, and the tickets it left out, each with why: blocked by which open tickets, or held by a label; stacks gives each ready ticket built on a blocker's PR.
  async readyWithSkips(projectKey: string, state: StateType, delegate?: string, type?: string): Promise<Selection> {
    return this.select(projectKey, state, delegate, type, true)
  }

  // The one rule for a ready ticket; blockers are read when explaining or when a ticket could stack on one, else a blocked ticket is only blocked.
  private async select(projectKey: string, state: StateType, delegate: string | undefined, type: string | undefined, explain: boolean): Promise<Selection> {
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
    const mine = columns.flat().filter(raw => !raw.archived && (typeId === undefined || raw.typeId === typeId))
    const outcomes = explain || this.openPullRequests
      ? await this.blockedOutcomes(project, mine.filter(raw => blockedIds.has(raw.id)), blockedIds)
      : new Map<number, Outcome>()

    const ready: Issue[] = []
    const skipped: { issue: Issue; reason: SkipReason }[] = []
    const stacks = new Map<number, StacksOn>()
    for (const raw of mine) {
      const issue = project.toIssue(raw)
      const label = project.labelName(raw.labelIds.find(l => hold.has(l)))
      const outcome = blockedIds.has(raw.id) ? outcomes.get(raw.id) ?? { reason: UNKNOWN_BLOCKER } : undefined
      const reason: SkipReason | undefined = outcome?.reason
        ?? (label ? { key: `label:${label.toLowerCase()}`, text: `held by the label ${label}` } : undefined)
      if (reason) skipped.push({ issue, reason })
      else {
        ready.push(issue)
        if (outcome?.stacksOn) stacks.set(raw.id, outcome.stacksOn)
      }
    }

    return { ready: ready.sort(byQueueOrder), skipped, stacks }
  }

  // Each blocked ticket's outcome, from the kept ones or read afresh; a read that fails is not kept and is tried again next poll, so it never stops the queue.
  private async blockedOutcomes(project: Project, blocked: RawIssue[], blockedIds: Set<number>): Promise<Map<number, Outcome>> {
    // A ticket that left the blocked list is read afresh if it comes back; the rest are looked up together.
    const now = Date.now()
    const fresh = new Map<number, Outcome>()
    for (const [id, kept] of this.blockers) if (!blockedIds.has(id) || now - kept.at >= BLOCKERS_FRESH_MS) this.blockers.delete(id)
    await Promise.all(blocked.filter(raw => !this.blockers.has(raw.id)).map(async raw => {
      const read = await this.blockedOutcome(project, raw.id).catch(() => undefined)
      if (read) fresh.set(raw.id, read.outcome)
      if (read?.keep) this.blockers.set(raw.id, { outcome: read.outcome, at: now })
    }))

    return new Map(blocked.flatMap(raw => {
      const outcome = this.blockers.get(raw.id)?.outcome ?? fresh.get(raw.id)
      return outcome ? [[raw.id, outcome] as const] : []
    }))
  }

  // Which open tickets block this one, from its links; each blocker is in the key, so a new one is a new reason.
  // One blocker in review with a single open, ready PR into main lets it stack instead.
  // Whatever one open blocker gives is read afresh each time, as its column or PR can change while the ticket stays blocked.
  private async blockedOutcome(project: Project, issueId: number): Promise<{ outcome: Outcome; keep: boolean }> {
    const full = (await this.client.call("get_issue", { issueId })) as { links?: RawLink[] }
    const open = (full.links ?? [])
      .filter(l => l.kind === "blocks" && l.direction === "inward" && !l.issue.archived && project.isOpenColumn(l.issue.columnId))
      .map(l => l.issue)
      .sort((a, b) => a.identifier.localeCompare(b.identifier))
    if (!open.length) return { outcome: { reason: UNKNOWN_BLOCKER }, keep: true }
    const by = open.map(i => i.identifier)
    const reason = { key: `blocked:${by.join(",")}`, text: `blocked by ${by.map(key => `${key} (open)`).join(", ")}` }
    const only = open.length === 1 ? open[0]! : undefined
    if (!only || !this.openPullRequests) return { outcome: { reason }, keep: true }
    if (!project.isReviewColumn(only.columnId)) return { outcome: { reason }, keep: false }

    const branch = `fl0/${only.identifier.toLowerCase()}`
    const prs = await this.openPullRequests(branch).catch(() => undefined)
    if (!prs) return { outcome: { reason }, keep: false }
    const pr = prs.length === 1 ? prs[0]! : undefined
    // A PR into an fl0/ branch is itself stacked, and stacks go one deep; one into any other branch isn't on its way to main.
    const stackable = pr && !pr.draft && pr.base === STACK_BASE

    return { outcome: stackable ? { stacksOn: { key: only.identifier, pr: pr.number, branch } } : { reason }, keep: false }
  }
}

// One of an issue's relations as get_issue gives it; a blocker reads as kind blocks, direction inward.
interface RawLink {
  kind: string
  direction: "inward" | "outward"
  issue: { identifier: string; columnId: number; archived?: boolean }
}
