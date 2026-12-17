import { z } from "zod"
import type { OpDef } from "../adapter.ts"
import { Issue, Priority, StateType, type Plan, type RawIssue } from "./plan.ts"

const op = <I extends z.ZodType, O extends z.ZodType>(def: OpDef<I, O>) => def

// Store node args are strings, so lists arrive comma separated.
const csv = z
  .union([z.string(), z.array(z.string())])
  .transform(v => (Array.isArray(v) ? v : v.split(",")).map(s => s.trim()).filter(Boolean))

const IssueRef = z.object({ key: z.string().min(1) })

const NewIssue = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  type: z.string().optional(),
  labels: csv.default([]),
  priority: Priority.optional(),
  parent: z.string().optional(),
})
type NewIssue = z.infer<typeof NewIssue>

// A list arrives as rendered template text, so a JSON string is parsed before it is checked.
const NewIssues = z.preprocess((value, ctx) => {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value)
  } catch {
    ctx.addIssue({ code: "custom", message: "issues must be a JSON array of { title, description, ... }" })
    return z.NEVER
  }
}, z.array(NewIssue))

async function create(p: Plan, projectKey: string, state: z.infer<typeof StateType>, input: NewIssue) {
  const project = await p.project(projectKey)
  const parentId = input.parent ? (await p.issue(input.parent)).raw.id : undefined
  const created = (await p.client.call("create_issue", {
    projectKey,
    title: input.title,
    columnId: project.column(state).id,
    labelIds: input.labels.map(name => project.labelId(name)),
    ...(input.description ? { description: input.description } : {}),
    ...(input.type ? { typeId: project.typeId(input.type) } : {}),
    ...(input.priority ? { priority: input.priority } : {}),
    ...(parentId === undefined ? {} : { parentId }),
  })) as RawIssue

  return project.toIssue(created)
}

// A long description must not crowd the other tickets out of a picker's prompt.
const MAX_DESCRIPTION_CHARS = 1500

function clip(description: string | null | undefined): string | undefined {
  if (!description || description.length <= MAX_DESCRIPTION_CHARS) return description ?? undefined

  return `${description.slice(0, MAX_DESCRIPTION_CHARS)}\n\n[… ${description.length - MAX_DESCRIPTION_CHARS} more characters cut]`
}

export function itsaplanOps(plan: () => Promise<Plan>) {
  return {
    nextIssue: op({
      input: z.object({ project: z.string().min(1), state: StateType.default("unstarted"), delegate: z.string().min(1).optional() }),
      output: z.object({ issue: Issue.nullable() }),
      run: async ({ project, state, delegate }) => ({ issue: (await (await plan()).ready(project, state, delegate))[0] ?? null }),
    }),

    // The head of the queue in any state, read whole without comments, so a picker can judge each ticket by what it asks for.
    readyIssues: op({
      input: z.object({
        project: z.string().min(1),
        state: StateType.default("backlog"),
        delegate: z.string().min(1).optional(),
        limit: z.coerce.number().int().positive().default(15),
      }),
      output: z.object({ issues: z.array(Issue) }),
      run: async ({ project, state, delegate, limit }) => {
        const p = await plan()
        const head = (await p.ready(project, state, delegate)).slice(0, limit)
        const issues = []
        for (const issue of head) {
          const whole = await p.issue(issue.key)
          issues.push(whole.project.toIssue({ ...whole.raw, description: clip(whole.raw.description) }))
        }

        return { issues }
      },
    }),

    readIssue: op({
      input: IssueRef,
      output: z.object({ issue: Issue }),
      run: async ({ key }) => {
        const { project, raw } = await (await plan()).issue(key)

        return { issue: project.toIssue(raw) }
      },
    }),

    moveIssue: op({
      // column names one column, for when several share a stateType, such as In Progress and In Review; assignee hands the issue to a member as it moves.
      // from moves it only while it sits in that column, so a late answer can't pull back a ticket that is already being built.
      input: IssueRef.extend({
        state: StateType.optional(),
        column: z.string().min(1).optional(),
        assignee: z.string().min(1).optional(),
        from: z.string().min(1).optional(),
      }),
      output: z.object({ issue: Issue, moved: z.boolean() }),
      run: async ({ key, state, column, assignee, from }) => {
        if (!state && !column) throw new Error("itsaplan: moveIssue needs a state or a column")
        const p = await plan()
        const { project, raw } = await p.issue(key)
        const target = column ? project.columnNamed(column) : project.column(state!)
        if (from && project.columnNamed(from).id !== raw.columnId) return { issue: project.toIssue(raw), moved: false }

        const already = column ? [target.id] : project.columnsOf(state!)
        const assigneeUserId = assignee ? project.memberId(assignee) : undefined
        const change = {
          ...(already.includes(raw.columnId) ? {} : { columnId: target.id }),
          ...(assigneeUserId && raw.assigneeUserId !== assigneeUserId ? { assigneeUserId } : {}),
        }
        if (Object.keys(change).length === 0) return { issue: project.toIssue(raw), moved: false }
        const moved = (await p.client.call("update_issue", { issueId: raw.id, ...change })) as RawIssue

        return { issue: project.toIssue(moved), moved: "columnId" in change }
      },
    }),

    comment: op({
      input: IssueRef.extend({ body: z.string().min(1), replyTo: z.coerce.number().int().optional() }),
      output: z.object({ commentId: z.number(), key: z.string() }),
      run: async ({ key, body, replyTo }) => {
        const p = await plan()
        const { raw } = await p.issue(key)
        const comment = (await p.client.call("add_comment", {
          issueId: raw.id,
          body,
          ...(replyTo === undefined ? {} : { replyToId: replyTo }),
        })) as { id: number }
        return { commentId: comment.id, key: raw.identifier }
      },
    }),

    label: op({
      input: IssueRef.extend({ add: csv.default([]), remove: csv.default([]) }),
      output: z.object({ issue: Issue }),
      run: async ({ key, add, remove }) => {
        const p = await plan()
        const { project, raw } = await p.issue(key)
        const removeIds = new Set(remove.map(name => project.labelId(name)))
        const labelIds = [...new Set([...raw.labelIds, ...add.map(name => project.labelId(name))])].filter(id => !removeIds.has(id))
        const updated = (await p.client.call("update_issue", { issueId: raw.id, labelIds })) as RawIssue
        return { issue: project.toIssue(updated) }
      },
    }),

    listIssues: op({
      input: z.object({ project: z.string().min(1), state: StateType.optional() }),
      output: z.object({ issues: z.array(Issue) }),
      // Titles, states and labels only: list_issues leaves out descriptions, and a list is for seeing what exists.
      run: async ({ project, state }) => {
        const p = await plan()
        const proj = await p.project(project)
        const raw = state
          ? (await Promise.all(proj.columnsOf(state).map(columnId => p.list(project, { columnId })))).flat()
          : await p.list(project, {})

        return { issues: raw.filter(i => !i.archived).map(i => proj.toIssue(i)) }
      },
    }),

    createIssue: op({
      input: NewIssue.extend({
        project: z.string().min(1),
        // Backlog by default so a new issue does not enter the queue until someone readies it.
        state: StateType.default("backlog"),
      }),
      output: z.object({ issue: Issue }),
      run: async ({ project, state, ...input }) => ({ issue: await create(await plan(), project, state, input) }),
    }),

    createIssues: op({
      input: z.object({
        project: z.string().min(1),
        issues: NewIssues,
        // Added to every issue in the list, on top of its own.
        labels: csv.default([]),
        state: StateType.default("backlog"),
      }),
      output: z.object({ issues: z.array(Issue) }),
      run: async ({ project, issues, labels, state }) => {
        const p = await plan()
        const created: Issue[] = []
        // One at a time, so the board numbers them in the order given.
        for (const issue of issues) created.push(await create(p, project, state, { ...issue, labels: [...new Set([...labels, ...issue.labels])] }))

        return { issues: created }
      },
    }),
  }
}
