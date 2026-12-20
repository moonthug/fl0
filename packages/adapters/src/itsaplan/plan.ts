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
    }
  }
}

// Ids are per project, so every lookup goes through get_project once per project key.
// How long a blocked ticket's blockers are trusted before they are read again.
const BLOCKERS_FRESH_MS = 30 * 60_000

export class Plan {
  private projects = new Map<string, Promise<Project>>()

  constructor(readonly client: PlanClient) {}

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
  async ready(projectKey: string, state: StateType, delegate?: string, type?: string): Promise<Issue[]> {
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

    return columns
      .flat()
      .filter(i => !i.archived && !blockedIds.has(i.id) && !i.labelIds.some(l => hold.has(l)))
      .filter(i => typeId === undefined || i.typeId === typeId)
      .map(i => project.toIssue(i))
      .sort(byQueueOrder)
  }

  // Each blocked ticket's reason, read once while it stays blocked, so a poll doesn't call get_issue for every one.
  private readonly blockers = new Map<number, { reason: SkipReason; at: number }>()

  // As ready, and the tickets in those columns it left out, each with why: not delegated, blocked or held by a label.
  async readyWithSkips(projectKey: string, state: StateType, delegate?: string, type?: string): Promise<{ ready: Issue[]; skipped: { issue: Issue; reason: SkipReason }[] }> {
    const project = await this.project(projectKey)
    const memberId = delegate ? project.memberId(delegate) : undefined
    const [columns, blocked] = await Promise.all([
      Promise.all(project.columnsOf(state).map(columnId => this.list(projectKey, { columnId }))),
      this.list(projectKey, { blocked: "true" }),
    ])
    const blockedIds = new Set(blocked.map(i => i.id))
    const hold = project.holdLabelIds()
    const typeId = type ? project.typeId(type) : undefined
    const ready: Issue[] = []
    const skipped: { issue: Issue; reason: SkipReason }[] = []
    // A ticket that left the blocked list is read afresh if it comes back; the rest are looked up together.
    const now = Date.now()
    for (const [id, kept] of this.blockers) if (!blockedIds.has(id) || now - kept.at >= BLOCKERS_FRESH_MS) this.blockers.delete(id)
    const mine = (raw: RawIssue) => !raw.archived && (typeId === undefined || raw.typeId === typeId) && (memberId === undefined || raw.delegateUserId === memberId)
    const unread = columns.flat().filter(raw => mine(raw) && blockedIds.has(raw.id) && !this.blockers.has(raw.id))
    await Promise.all(unread.map(async raw => this.blockers.set(raw.id, { reason: await this.blockedReason(project, raw.id), at: now })))

    for (const raw of columns.flat()) {
      if (raw.archived || (typeId !== undefined && raw.typeId !== typeId)) continue
      const issue = project.toIssue(raw)
      const label = project.labelName(raw.labelIds.find(l => hold.has(l)))
      const reason: SkipReason | undefined = memberId !== undefined && raw.delegateUserId !== memberId ? { key: "not-delegated", text: `not delegated to ${delegate}` }
        : blockedIds.has(raw.id) ? this.blockers.get(raw.id)!.reason
          : label ? { key: `label:${label.toLowerCase()}`, text: `held by the label ${label}` }
            : undefined
      if (reason) skipped.push({ issue, reason })
      else ready.push(issue)
    }

    return { ready: ready.sort(byQueueOrder), skipped }
  }

  // Which open tickets block this one, from its links; each blocker is in the key, so a new one is a new reason.
  private async blockedReason(project: Project, issueId: number): Promise<SkipReason> {
    const full = (await this.client.call("get_issue", { issueId })) as { links?: RawLink[] }
    const by = (full.links ?? [])
      .filter(l => l.kind === "blocks" && l.direction === "inward" && !l.issue.archived && project.isOpenColumn(l.issue.columnId))
      .map(l => l.issue.identifier)
      .sort()
    if (!by.length) return { key: "blocked", text: "blocked by an open ticket" }

    return { key: `blocked:${by.join(",")}`, text: `blocked by ${by.map(key => `${key} (open)`).join(", ")}` }
  }
}

// One of an issue's relations as get_issue gives it; a blocker reads as kind blocks, direction inward.
interface RawLink {
  kind: string
  direction: "inward" | "outward"
  issue: { identifier: string; columnId: number; archived?: boolean }
}
