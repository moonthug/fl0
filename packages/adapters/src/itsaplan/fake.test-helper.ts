import type { PlanClient } from "./client.ts"
import type { RawInitiative, RawIssue } from "./plan.ts"

// An in-memory itsaplan with the column and label ids deliberately unlike FL0's, so nothing hard-coded passes.
export function fakePlan() {
  const project = {
    project: { id: 9, key: "TST" },
    columns: [
      { id: 100, name: "Ideas", stateType: "backlog", position: 0 },
      { id: 101, name: "Ready", stateType: "unstarted", position: 1 },
      { id: 106, name: "Blocked", stateType: "started", position: 1.5 },
      { id: 102, name: "In Progress", stateType: "started", position: 2 },
      { id: 103, name: "Shipped", stateType: "completed", position: 3 },
      { id: 104, name: "Dropped", stateType: "canceled", position: 4 },
      { id: 105, name: "In Review", stateType: "started", position: 5 },
    ],
    labels: [
      { id: 200, name: "engine" },
      { id: 201, name: "Parked" },
      { id: 202, name: "adapters" },
      { id: 203, name: "research" },
      { id: 204, name: "canvas" },
      { id: 205, name: "proposed" },
      { id: 206, name: "self-improvement" },
      { id: 207, name: "not-progressed" },
    ],
    issueTypes: [{ id: 300, name: "Feature", isDefault: true }, { id: 301, name: "Bug", isDefault: false }, { id: 302, name: "Research", isDefault: false }],
    assignees: [
      { userId: "u-person", name: "alex", username: "alex" },
      { userId: "u-bot", name: "fl0 Bot", username: "fl0-bot" },
    ],
  }
  const issues: RawIssue[] = []
  const initiatives: (RawInitiative & { labelIds: number[] })[] = []
  const attachments: { id: string; issueId: number; filename: string; contentType: string; contentBase64: string; url: string }[] = []
  const blocks: [blocker: number, blocked: number][] = []
  const comments: { id: number; issueId: number; kind: string; body: string; actorName: string; createdAt: string; replyToId: number | null }[] = []
  const calls: { tool: string; args: Record<string, unknown> }[] = []
  let nextId = 1
  let clock = Date.parse("2026-12-01T00:00:00Z")
  const tick = () => new Date((clock += 1000)).toISOString()

  const add = (fields: Partial<RawIssue> & { title: string }): RawIssue => {
    const now = tick()
    const issue: RawIssue = {
      id: nextId,
      sequenceNumber: nextId,
      identifier: `TST-${nextId}`,
      priority: null,
      columnId: 101,
      labelIds: [],
      createdAt: now,
      updatedAt: now,
      ...(fields.columnId === 103 ? { completedAt: now } : {}),
      ...fields,
    }
    nextId++
    issues.push(issue)
    return issue
  }
  const find = (id: unknown) => {
    const issue = issues.find(i => i.id === Number(id))
    if (!issue) throw new Error(`itsaplan get_issue failed (404): not found`)
    return issue
  }
  // Like the real board: one issue read alone carries its initiative whole, where a list gives only its id.
  const alone = ({ initiativeId, archived, ...issue }: RawIssue) => {
    const initiative = initiatives.find(i => i.id === initiativeId)
    return { ...issue, archivedAt: archived ? issue.updatedAt : null, initiative: initiative ? { id: initiative.id, title: initiative.title, status: initiative.status } : null }
  }
  const isOpen = (i: RawIssue) => ![103, 104].includes(i.columnId)

  const client: PlanClient = {
    async call(tool, args) {
      calls.push({ tool, args })
      switch (tool) {
        case "get_project":
          if (args.projectKey !== "TST") throw new Error("itsaplan get_project failed (404): no project")
          return project
        // Like the real get_issue: the issue with its links, a blocker read from the blocked one as kind blocks, inward.
        case "get_issue": {
          const issue = find(args.issueId)
          const links = blocks.filter(([, x]) => x === issue.id).map(([b], n) => {
            const blocker = find(b)
            return { id: 900 + n, kind: "blocks", direction: "inward", issue: { id: blocker.id, identifier: blocker.identifier, columnId: blocker.columnId, archived: false } }
          })
          return { ...alone(issue), links }
        }
        case "get_issue_by_number": {
          const issue = issues.find(i => i.sequenceNumber === Number(args.sequenceNumber))
          if (!issue) throw new Error("itsaplan get_issue_by_number failed (404): not found")
          return alone(issue)
        }
        case "list_issues":
          return issues
            .filter(i => !i.archived || args.includeArchived === "true")
            .filter(i => args.columnId === undefined || i.columnId === args.columnId)
            .filter(i => args.delegateUserId === undefined || i.delegateUserId === args.delegateUserId)
            .filter(i => args.blocked !== "true" || blocks.some(([b, x]) => x === i.id && isOpen(find(b))))
            .filter(i => args.labelIds === undefined || String(args.labelIds).split(",").every(l => i.labelIds.includes(Number(l))))
            .filter(i => args.updatedFrom === undefined || i.updatedAt >= String(args.updatedFrom))
            // Like the real list_issues: no description.
            .map(({ description: _, ...i }) => ({ ...i }))
        case "update_issue": {
          const issue = find(args.issueId)
          if (args.columnId !== undefined && Number(args.columnId) !== issue.columnId) issue.completedAt = Number(args.columnId) === 103 ? tick() : null
          if (args.columnId !== undefined) issue.columnId = Number(args.columnId)
          if (args.labelIds !== undefined) issue.labelIds = (args.labelIds as number[]).map(Number)
          if (args.assigneeUserId !== undefined) issue.assigneeUserId = args.assigneeUserId as string | null
          if (args.delegateUserId !== undefined) issue.delegateUserId = args.delegateUserId as string | null
          if (args.initiativeId !== undefined) issue.initiativeId = args.initiativeId as number | null
          if (args.title !== undefined) issue.title = args.title as string
          if (args.description !== undefined) issue.description = args.description as string
          issue.updatedAt = tick()
          return { ...issue }
        }
        case "archive_issue":
          find(args.issueId).archived = true
          return {}
        case "list_initiatives": {
          const found = initiatives.filter(i => i.title.toLowerCase().includes(String(args.search ?? "").toLowerCase()))
          const size = Number(args.pageSize ?? 25)
          return { items: found.slice((Number(args.page ?? 1) - 1) * size, Number(args.page ?? 1) * size), total: found.length }
        }
        case "create_initiative": {
          const initiative = {
            id: 700 + initiatives.length, title: String(args.title), description: args.description as string | undefined,
            status: (args.status as RawInitiative["status"] | undefined) ?? "proposed", labelIds: (args.labelIds as number[] | undefined) ?? [],
          }
          initiatives.push(initiative)
          return { ...initiative }
        }
        case "update_initiative": {
          const initiative = initiatives.find(i => i.id === Number(args.initiativeId))
          if (!initiative) throw new Error("itsaplan update_initiative failed (404): not found")
          if (args.status !== undefined) initiative.status = args.status as RawInitiative["status"]
          return { ...initiative }
        }
        case "list_attachments":
          return attachments.filter(a => a.issueId === Number(args.issueId)).map(({ contentBase64: _, ...a }) => a)
        case "add_attachment": {
          const id = `att-${attachments.length}`
          attachments.push({ id, issueId: find(args.issueId).id, filename: String(args.filename), contentType: String(args.contentType), contentBase64: String(args.contentBase64), url: `https://plan.test/api/attachments/${id}/raw` })
          return attachments.at(-1)
        }
        case "add_comment": {
          const issue = find(args.issueId)
          const comment = {
            id: 5000 + comments.length, issueId: issue.id, kind: "comment", body: String(args.body),
            // The adapter never passes an author, so what it posts comes from fl0's own user.
            actorName: (args.author as string | undefined) ?? "fl0 Bot", createdAt: tick(), replyToId: (args.replyToId as number | undefined) ?? null,
          }
          comments.push(comment)
          issue.updatedAt = comment.createdAt
          return comment
        }
        case "create_issue":
          return { ...add({
            title: String(args.title),
            columnId: Number(args.columnId),
            labelIds: (args.labelIds as number[] | undefined) ?? [],
            priority: (args.priority as string | undefined) ?? null,
            description: args.description as string | undefined,
            ...(args.typeId === undefined ? {} : { typeId: Number(args.typeId) }),
            ...(args.initiativeId === undefined ? {} : { initiativeId: Number(args.initiativeId) }),
            ...(args.delegateUserId === undefined ? {} : { delegateUserId: args.delegateUserId as string }),
          }) }
        // Like the real link_issues: kind is read from issueId, so blocked_by makes the target its blocker.
        case "link_issues": {
          const issue = find(args.issueId)
          const target = find(args.targetIssueId)
          if (args.kind === "blocked_by") blocks.push([target.id, issue.id])
          else if (args.kind === "blocks") blocks.push([issue.id, target.id])
          else throw new Error(`fake itsaplan link_issues has no kind ${String(args.kind)}`)
          return { id: 900 + blocks.length }
        }
        case "list_issue_activity": {
          const mine = comments.filter(c => c.issueId === Number(args.issueId))
          const ordered = args.order === "asc" ? mine : mine.reverse()
          return { items: ordered.slice(0, args.limit === undefined ? undefined : Number(args.limit)), nextCursor: null }
        }
        default:
          throw new Error(`fake itsaplan has no tool ${tool}`)
      }
    },
  }
  return {
    client,
    calls,
    issues,
    initiatives,
    attachments,
    comments,
    add,
    block: (blocker: RawIssue, blocked: RawIssue) => blocks.push([blocker.id, blocked.id]),
    // Adds a comment as someone else would, outside the adapter.
    comment: (issue: RawIssue, body: string, by: { author?: string; replyToId?: number } = {}) =>
      client.call("add_comment", { issueId: issue.id, body, author: "alex", ...by }),
    // Edits a comment in place: like the real board, it keeps its id and createdAt.
    edit: (commentId: number, body: string) => {
      const comment = comments.find(c => c.id === commentId)
      if (!comment) throw new Error(`fake itsaplan has no comment ${commentId}`)
      comment.body = body
    },
    // Moves the fake clock to the real one so the commented trigger's time window lines up.
    syncClock: () => (clock = Date.now()),
  }
}
