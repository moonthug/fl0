import { z } from "zod"
import type { OpDef } from "../adapter.ts"
import { Issue, Priority, StateType, type Plan, type RawIssue } from "./plan.ts"

const op = <I extends z.ZodType, O extends z.ZodType>(def: OpDef<I, O>) => def

// Store node args are strings, so lists arrive comma separated.
const csv = z
  .union([z.string(), z.array(z.string())])
  .transform(v => (Array.isArray(v) ? v : v.split(",")).map(s => s.trim()).filter(Boolean))

const IssueRef = z.object({ key: z.string().min(1) })

export function itsaplanOps(plan: () => Promise<Plan>) {
  return {
    nextIssue: op({
      input: z.object({ project: z.string().min(1), state: StateType.default("unstarted") }),
      output: z.object({ issue: Issue.nullable() }),
      run: async ({ project, state }) => ({ issue: (await (await plan()).ready(project, state))[0] ?? null }),
    }),

    moveIssue: op({
      input: IssueRef.extend({ state: StateType }),
      output: z.object({ issue: Issue }),
      run: async ({ key, state }) => {
        const p = await plan()
        const { project, raw } = await p.issue(key)
        const target = project.column(state)
        if (project.columnsOf(state).includes(raw.columnId)) return { issue: project.toIssue(raw) }
        const moved = (await p.client.call("update_issue", { issueId: raw.id, columnId: target.id })) as RawIssue
        return { issue: project.toIssue(moved) }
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

    createIssue: op({
      input: z.object({
        project: z.string().min(1),
        title: z.string().min(1),
        description: z.string().optional(),
        // Backlog by default so a new issue does not enter the queue until someone readies it.
        state: StateType.default("backlog"),
        type: z.string().optional(),
        labels: csv.default([]),
        priority: Priority.optional(),
        parent: z.string().optional(),
      }),
      output: z.object({ issue: Issue }),
      run: async input => {
        const p = await plan()
        const project = await p.project(input.project)
        const parentId = input.parent ? (await p.issue(input.parent)).raw.id : undefined
        const created = (await p.client.call("create_issue", {
          projectKey: input.project,
          title: input.title,
          columnId: project.column(input.state).id,
          labelIds: input.labels.map(name => project.labelId(name)),
          ...(input.description ? { description: input.description } : {}),
          ...(input.type ? { typeId: project.typeId(input.type) } : {}),
          ...(input.priority ? { priority: input.priority } : {}),
          ...(parentId === undefined ? {} : { parentId }),
        })) as RawIssue
        return { issue: project.toIssue(created) }
      },
    }),
  }
}
