import { createHash } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import { extname, join } from "node:path"
import { fieldHelp } from "@fl0/graph"
import { z } from "zod"
import type { OpDef } from "../adapter.ts"
import { hasMarker, marker, withMarker } from "../idempotency.ts"
import { comments, type RawActivity } from "./triggers.ts"
import { InitiativeStatus, Issue, Priority, StateType, type Plan, type RawInitiative, type RawIssue } from "./plan.ts"

const op = <I extends z.ZodType, O extends z.ZodType>(def: OpDef<I, O>) => def

// Store node args are strings, so lists arrive comma separated.
const csv = z
  .union([z.string(), z.array(z.string())])
  .transform(v => (Array.isArray(v) ? v : v.split(",")).map(s => s.trim()).filter(Boolean))

const IssueRef = z.object({ key: z.string().min(1).meta(fieldHelp(["The ticket's key, such as `PROJ-42` or `{{trigger.issue.key}}`."], ["{{trigger.issue.key}}"])) })
const Project = z.string().min(1).meta(fieldHelp(["The project's key, such as `PROJ`."], ["PROJ"]))

const NewIssue = z.object({
  title: z.string().min(1).meta(fieldHelp(["The new ticket's title."], ["Flaky login test"])),
  description: z.string().optional().meta(fieldHelp(["The new ticket's description, in Markdown."], ["{{nodes.build.output.summary}}"])),
  type: z.string().optional().meta(fieldHelp(["The name of the ticket's type in the project, such as `Bug`."], ["Bug"])),
  labels: csv.default([]).meta(fieldHelp(["Label names to give it, separated by commas, such as `bug,ui`. Defaults to none."], ["bug,ui"])),
  priority: Priority.optional().meta(fieldHelp(["The ticket's priority: `urgent`, `high`, `medium` or `low`."])),
  parent: z.string().optional().meta(fieldHelp(["The key of the ticket it belongs under, such as `PROJ-40`."], ["PROJ-40"])),
  initiative: z.coerce.number().int().optional().meta(fieldHelp(["The id of the initiative it goes in, such as another ticket's `{{trigger.issue.initiative}}`. Left out, none."], ["{{trigger.issue.initiative}}"])),
  delegate: z.string().min(1).optional().meta(fieldHelp(["The member it is delegated to, by username, such as `build-bot`. Left out, none."], ["build-bot"])),
  blockedBy: csv.optional().meta(fieldHelp(["Keys of the tickets that block this one, separated by commas, such as `PROJ-15`. In createIssues, `#0` names the first ticket of the same list."], ["PROJ-15"])),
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

// The issue an earlier attempt with this key made, found by title among `listed`, then by the marker in its description.
async function made(p: Plan, listed: RawIssue[], title: string, key: string) {
  for (const candidate of listed.filter(i => i.title === title && !i.archived)) {
    const { project, raw } = await p.issue(candidate.identifier)
    if (hasMarker(raw.description, key)) return project.toIssue(raw)
  }
}

// Makes an initiative unless an earlier attempt with this key did, found by title, then by the marker in its description.
async function createInitiative(p: Plan, projectKey: string, input: { title: string; description?: string; status: InitiativeStatus; labelIds?: number[] }, key: string): Promise<RawInitiative> {
  const done = (await p.initiatives(projectKey, input.title)).find(i => i.title === input.title && hasMarker(i.description, key))
  if (done) return done

  return (await p.client.call("create_initiative", {
    projectKey, ...input, description: input.description ? withMarker(input.description, key) : marker(key),
  })) as RawInitiative
}

// The image types a board shows inline.
const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" }

interface RawAttachment { id: string; filename: string; url: string }

// A `#n` names a ticket of the same createIssues list, which only an earlier one of that list can be.
const LIST_PLACE = /^#(\d+)$/

// Swaps each `#n` for the key of ticket n of the list, which must come before `index`.
function placed(blockedBy: string[] | undefined, index: number, keys: (string | undefined)[]): string[] | undefined {
  return blockedBy?.map(ref => {
    const place = LIST_PLACE.exec(ref)
    if (!place) return ref
    const n = Number(place[1])
    if (n >= index) throw new Error(`itsaplan: ticket #${index}'s blockedBy names ${ref}, which isn't an earlier ticket of the list`)
    return keys[n]!
  })
}

// Every blocker exists and none is a list place, checked before a ticket is made.
async function blockerIds(p: Plan, blockedBy: string[] = []) {
  const ids: { key: string; id: number }[] = []
  for (const key of blockedBy) {
    if (LIST_PLACE.test(key)) throw new Error(`itsaplan: blockedBy ${key} names a ticket of a createIssues list, so it can't be used here`)
    ids.push({ key, id: (await p.issue(key)).raw.id })
  }
  return ids
}

// Links the ticket blocked by each blocker it isn't linked to yet, so a retry adds none twice.
async function link(p: Plan, issueId: number, blockers: { key: string; id: number }[], fresh: boolean) {
  if (!blockers.length) return
  const linked = new Set<string>()
  if (!fresh) {
    const full = (await p.client.call("get_issue", { issueId })) as { links?: { kind: string; direction: string; issue: { identifier: string } }[] }
    for (const l of full.links ?? []) if (l.kind === "blocks" && l.direction === "inward") linked.add(l.issue.identifier)
  }
  for (const blocker of blockers) {
    if (linked.has(blocker.key)) continue
    await p.client.call("link_issues", { issueId, targetIssueId: blocker.id, kind: "blocked_by" })
  }
}

// Makes the issue, blocked by its blockers, unless an earlier attempt with this key did; `listed` is the project's issues, read once per op.
async function create(p: Plan, projectKey: string, state: z.infer<typeof StateType>, input: NewIssue, key: string, listed: RawIssue[], delegateUserId?: string, ownInitiative = false) {
  const blockers = await blockerIds(p, input.blockedBy)
  const done = await made(p, listed, input.title, key)
  if (done) {
    await link(p, (await p.issue(done.key)).raw.id, blockers, false)
    return done
  }
  const project = await p.project(projectKey)
  const parentId = input.parent ? (await p.issue(input.parent)).raw.id : undefined
  const columnId = project.column(state).id
  const labelIds = input.labels.map(name => project.labelId(name))
  const typeId = input.type ? project.typeId(input.type) : undefined
  // Made only once the ticket's own fields are known to be good, so a bad one leaves no empty initiative.
  const initiativeId = ownInitiative
    ? (await createInitiative(p, projectKey, { title: input.title, description: input.description, status: "proposed", labelIds }, key)).id
    : input.initiative
  const created = (await p.client.call("create_issue", {
    projectKey,
    title: input.title,
    columnId,
    labelIds,
    description: input.description ? withMarker(input.description, key) : marker(key),
    ...(typeId === undefined ? {} : { typeId }),
    ...(input.priority ? { priority: input.priority } : {}),
    ...(parentId === undefined ? {} : { parentId }),
    ...(initiativeId === undefined ? {} : { initiativeId }),
    ...(delegateUserId === undefined ? {} : { delegateUserId }),
  })) as RawIssue
  await link(p, created.id, blockers, true)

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
      effect: "read",
      input: z.object({
        project: Project,
        state: StateType.default("unstarted").meta(fieldHelp(["The kind of column to take the next ticket from. Defaults to `unstarted`."])),
        delegate: z.string().min(1).optional().meta(fieldHelp(["Only tickets delegated to this member, by username, such as `build-bot`. Left out, any ticket."], ["build-bot"])),
      }),
      output: z.object({ issue: Issue.nullable() }),
      run: async ({ project, state, delegate }) => ({ issue: (await (await plan()).ready(project, state, delegate))[0] ?? null }),
    }),

    // The head of the queue in any state, read whole without comments, so a picker can judge each ticket by what it asks for.
    readyIssues: op({
      effect: "read",
      input: z.object({
        project: Project,
        state: StateType.default("backlog").meta(fieldHelp(["The kind of column to read the queue of. Defaults to `backlog`."])),
        delegate: z.string().min(1).optional().meta(fieldHelp(["Only tickets delegated to this member, by username, such as `build-bot`. Left out, any ticket."], ["build-bot"])),
        exceptType: z.string().min(1).optional().meta(fieldHelp(["Leaves out tickets of this type, by name, such as `Research`. Left out, none."], ["Research"])),
        limit: z.coerce.number().int().positive().default(15).meta(fieldHelp(["The most tickets to read, from the head of the queue. Defaults to `15`."])),
      }),
      output: z.object({ issues: z.array(Issue) }),
      run: async ({ project, state, delegate, exceptType, limit }) => {
        const p = await plan()
        const head = (await p.ready(project, state, delegate, undefined, exceptType)).slice(0, limit)
        const issues = []
        for (const issue of head) {
          const whole = await p.issue(issue.key)
          issues.push(whole.project.toIssue({ ...whole.raw, description: clip(whole.raw.description) }))
        }

        return { issues }
      },
    }),

    readIssue: op({
      effect: "read",
      input: IssueRef,
      output: z.object({ issue: Issue }),
      run: async ({ key }) => {
        const { project, raw } = await (await plan()).issue(key)

        return { issue: project.toIssue(raw) }
      },
    }),

    moveIssue: op({
      effect: "idempotent",
      // column names one column, for when several share a stateType, such as In Progress and In Review; assignee hands the issue to a member as it moves.
      // from moves it only while it sits in that column, so a late answer can't pull back a ticket that is already being built.
      input: IssueRef.extend({
        state: StateType.optional().meta(fieldHelp(["The kind of column to move it to, such as `started` or `completed`. Give this or column."])),
        column: z.string().min(1).optional().meta(fieldHelp(["The name of the column to move it to, for when several share a kind, such as `In Review`. Give this or state."], ["In Review"])),
        assignee: z.string().min(1).optional().meta(fieldHelp(["A member to assign it to as it moves, by username, such as `jdoe`."], ["jdoe"])),
        from: z.string().min(1).optional().meta(fieldHelp(["Moves it only while it is in the column of this name, such as `Backlog`, so a late answer can't pull back a ticket already moved on."], ["Backlog"])),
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

    moveIssues: op({
      effect: "idempotent",
      input: z.object({
        keys: csv.meta(fieldHelp(["The keys of the tickets to move, separated by commas, such as `PROJ-41,PROJ-42`."], ["PROJ-41,PROJ-42"])),
        state: StateType.meta(fieldHelp(["The kind of column to move them to, such as `unstarted`."])),
        from: z.string().min(1).optional().meta(fieldHelp(["Moves only the ones in the column of this name, such as `Backlog`, so a late answer can't pull back a ticket already moved on."], ["Backlog"])),
      }),
      output: z.object({ issues: z.array(Issue), moved: z.array(z.string()) }),
      run: async ({ keys, state, from }) => {
        const p = await plan()
        // Every key is read before any ticket moves, so a wrong one moves none.
        const read = []
        for (const key of keys) read.push(await p.issue(key))

        const issues: Issue[] = []
        const moved: string[] = []
        for (const { project, raw } of read) {
          const stays = project.columnsOf(state).includes(raw.columnId) || (from !== undefined && project.columnNamed(from).id !== raw.columnId)
          if (stays) {
            issues.push(project.toIssue(raw))
            continue
          }
          issues.push(project.toIssue((await p.client.call("update_issue", { issueId: raw.id, columnId: project.column(state).id })) as RawIssue))
          moved.push(raw.identifier)
        }

        return { issues, moved }
      },
    }),

    archiveIssue: op({
      effect: "idempotent",
      input: IssueRef,
      output: z.object({ key: z.string(), archived: z.boolean() }),
      // archived is false when it already was.
      run: async ({ key }) => {
        const p = await plan()
        const { raw } = await p.issue(key)
        if (raw.archived || raw.archivedAt) return { key: raw.identifier, archived: false }
        await p.client.call("archive_issue", { issueId: raw.id })

        return { key: raw.identifier, archived: true }
      },
    }),

    setInitiativeStatus: op({
      effect: "keyed",
      input: IssueRef.extend({
        status: InitiativeStatus.meta(fieldHelp(["The status to give the initiative the ticket is in, such as `active` or `canceled`."])),
        create: z.union([z.boolean(), z.stringbool()]).default(false).meta(fieldHelp(["`true` puts a ticket that is in no initiative in a new one with its title and description. Defaults to `false`, which leaves such a ticket alone."])),
      }),
      output: z.object({ initiative: z.object({ id: z.number(), title: z.string(), status: InitiativeStatus }).nullable() }),
      run: async ({ key, status, create: make }, run) => {
        const p = await plan()
        const { project, raw } = await p.issue(key)
        const shown = ({ id, title }: { id: number; title: string }) => ({ initiative: { id, title, status } })

        if (raw.initiative) {
          if (raw.initiative.status !== status) await p.client.call("update_initiative", { initiativeId: raw.initiative.id, status })
          return shown(raw.initiative)
        }
        if (!make) return { initiative: null }

        const made = await createInitiative(p, project.key, { title: raw.title, description: project.toIssue(raw).description, status }, run.key)
        await p.client.call("update_issue", { issueId: raw.id, initiativeId: made.id })

        return shown(made)
      },
    }),

    // Puts a folder's images on a ticket, where the board shows them to whoever can see the ticket.
    attachImages: op({
      effect: "idempotent",
      input: IssueRef.extend({
        dir: z.string().min(1).meta(fieldHelp(["The folder on this machine the images (png, jpg, gif, webp) are read from.", "`{{run.workspace}}/designs`"], ["{{run.workspace}}/designs"])),
      }),
      output: z.object({ images: z.array(z.object({ name: z.string(), url: z.string() })) }),
      run: async ({ key, dir }) => {
        const p = await plan()
        const { raw } = await p.issue(key)
        const files = (await readdir(dir)).filter(f => IMAGE_TYPES[extname(f).toLowerCase()]).sort()
        const attached = (await p.client.call("list_attachments", { issueId: raw.id })) as RawAttachment[]

        const images: { name: string; url: string }[] = []
        for (const file of files) {
          const content = await readFile(join(dir, file))
          const ext = extname(file)
          const name = file.slice(0, -ext.length)
          // The content is in the name, so a retry finds what it attached and a redrawn image isn't taken for the old one.
          const filename = `${name}-${createHash("sha256").update(content).digest("hex").slice(0, 8)}${ext}`
          const there = attached.find(a => a.filename === filename)
            ?? ((await p.client.call("add_attachment", { issueId: raw.id, filename, contentType: IMAGE_TYPES[ext.toLowerCase()], contentBase64: content.toString("base64") })) as RawAttachment)
          images.push({ name, url: there.url })
        }

        return { images }
      },
    }),

    comment: op({
      effect: "keyed",
      input: IssueRef.extend({
        body: z.string().min(1).meta(fieldHelp(["The comment, in Markdown, filled in from `{{…}}` templates.", "`Pull request: {{nodes.pr.output.url}}`"], ["Pull request: {{nodes.pr.output.url}}"])),
        replyTo: z.coerce.number().int().optional().meta(fieldHelp(["The id of the comment this one answers, so it shows in that thread."], ["1234"])),
      }),
      output: z.object({ commentId: z.number(), key: z.string() }),
      run: async ({ key, body, replyTo }, run) => {
        const p = await plan()
        const { raw } = await p.issue(key)
        // An earlier attempt of this visit may have posted before it failed, so its comment is returned rather than posted again.
        const recent = (await p.client.call("list_issue_activity", { issueId: raw.id, filter: "comments", order: "desc", limit: 50 })) as { items: RawActivity[] }
        const posted = recent.items.find(a => a.kind === "comment" && hasMarker(a.body, run.key))
        if (posted) return { commentId: posted.id, key: raw.identifier }
        const comment = (await p.client.call("add_comment", {
          issueId: raw.id,
          body: withMarker(body, run.key),
          ...(replyTo === undefined ? {} : { replyToId: replyTo }),
        })) as { id: number }
        return { commentId: comment.id, key: raw.identifier }
      },
    }),

    setTitle: op({
      effect: "idempotent",
      input: IssueRef.extend({
        title: z.string().trim().min(1).meta(fieldHelp(["The ticket's new title, such as a person's edit of the old one."], ["{{nodes.ask.output.answer.title}}"])),
      }),
      output: z.object({ issue: Issue, changed: z.boolean() }),
      run: async ({ key, title }) => {
        const p = await plan()
        const { project, raw } = await p.issue(key)
        if (raw.title === title) return { issue: project.toIssue(raw), changed: false }

        const updated = (await p.client.call("update_issue", { issueId: raw.id, title })) as RawIssue

        return { issue: project.toIssue(updated), changed: true }
      },
    }),

    // Adds a paragraph to the end of a ticket's description, once: a line that is already there isn't added again.
    addToDescription: op({
      effect: "idempotent",
      input: IssueRef.extend({
        text: z.string().trim().min(1).meta(fieldHelp(["The paragraph to add, in Markdown, such as `Version: widgets@4`. Left out when the description already has it."], ["Version: widgets@4"])),
      }),
      output: z.object({ issue: Issue, added: z.boolean() }),
      run: async ({ key, text }) => {
        const p = await plan()
        const { project, raw } = await p.issue(key)
        const description = raw.description ?? ""
        // A whole line must match, so `widgets@4` isn't taken as there when `widgets@40` is.
        const there = text.includes("\n") ? description.includes(text) : description.split("\n").some(line => line.trim() === text)
        if (there) return { issue: project.toIssue(raw), added: false }

        const updated = (await p.client.call("update_issue", { issueId: raw.id, description: description ? `${description}\n\n${text}` : text })) as RawIssue

        return { issue: project.toIssue(updated), added: true }
      },
    }),

    label: op({
      effect: "idempotent",
      input: IssueRef.extend({
        add: csv.default([]).meta(fieldHelp(["Label names to add, separated by commas, such as `needs-info`. Defaults to none."], ["needs-info"])),
        remove: csv.default([]).meta(fieldHelp(["Label names to take off, separated by commas, such as `needs-info,stale`. Defaults to none."], ["needs-info"])),
      }),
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
      effect: "read",
      input: z.object({
        project: Project,
        state: StateType.optional().meta(fieldHelp(["Only tickets in columns of this kind, such as `backlog`. Left out, every ticket not archived."])),
        label: z.string().min(1).optional().meta(fieldHelp(["Only tickets with this label, such as `self-improvement`. Left out, any label."], ["self-improvement"])),
        archived: z.union([z.boolean(), z.stringbool()]).default(false).meta(fieldHelp(["`true` lists archived tickets too, such as to see what was turned down before. Defaults to `false`."])),
        anonymous: z.union([z.boolean(), z.stringbool()]).default(false).meta(fieldHelp(["`true` leaves out who each ticket is handed to, and who wrote each comment, so a report made from the list names no one. Defaults to `false`."])),
        whole: z.union([z.boolean(), z.stringbool()]).default(false).meta(fieldHelp(["`true` reads each ticket whole, with its description and newest comments: two calls a ticket, so narrow the list with `label` or `state`. Defaults to `false`."])),
      }),
      output: z.object({ issues: z.array(Issue) }),
      // Titles, states and labels unless read whole: list_issues leaves out descriptions, and a list is for seeing what exists.
      run: async ({ project, state, label, archived, anonymous, whole }) => {
        const p = await plan()
        const proj = await p.project(project)
        const withArchived = archived ? { includeArchived: "true" } : {}
        const raw = state
          ? (await Promise.all(proj.columnsOf(state).map(columnId => p.list(project, { columnId, ...withArchived })))).flat()
          : await p.list(project, withArchived)

        const listed = raw.filter(i => archived || !i.archived).map(i => proj.toIssue(i)).filter(i => label === undefined || i.labels.includes(label))
        const issues: Issue[] = []
        for (const issue of listed) {
          if (!whole) {
            issues.push(issue)
            continue
          }
          const read = await p.issue(issue.key)
          const said = await comments(p, read.raw.id)
          issues.push({ ...read.project.toIssue(read.raw), comments: anonymous ? said.map(c => ({ ...c, author: null })) : said })
        }

        return { issues: anonymous ? issues.map(({ delegate: _, ...i }) => i) : issues }
      },
    }),

    createIssue: op({
      effect: "keyed",
      input: NewIssue.extend({
        project: Project,
        // Backlog by default so a new issue does not enter the queue until someone readies it.
        state: StateType.default("backlog").meta(fieldHelp(["The kind of column it starts in. Defaults to `backlog`."])),
      }),
      output: z.object({ issue: Issue }),
      run: async ({ project, state, ...input }, { key }) => {
        const p = await plan()
        const delegateUserId = input.delegate === undefined ? undefined : (await p.project(project)).memberId(input.delegate)

        return { issue: await create(p, project, state, input, key, await p.list(project, {}), delegateUserId) }
      },
    }),

    createIssues: op({
      effect: "keyed",
      input: z.object({
        project: Project,
        issues: NewIssues.meta(fieldHelp(["The tickets to make, as a JSON list of `{ title, description, type, labels, priority, parent, initiative, delegate, blockedBy }`, such as an agent's output. Made in the order given; `blockedBy: [\"#0\"]` makes a ticket wait for the first of the list.", "`{{nodes.plan.output.tickets}}`", "`[{ \"title\": \"Flaky login test\", \"labels\": \"bug\" }]`"], ["{{nodes.plan.output.tickets}}"])),
        labels: csv.default([]).meta(fieldHelp(["Label names added to every ticket in the list, on top of its own, separated by commas, such as `idea`. Defaults to none."], ["idea"])),
        type: z.string().min(1).optional().meta(fieldHelp(["The type of every ticket that doesn't name its own, such as `Bug`."], ["Bug"])),
        initiative: z.coerce.number().int().optional().meta(fieldHelp(["The id of the initiative every ticket goes in, such as `{{trigger.issue.initiative}}`. Left out, none."], ["{{trigger.issue.initiative}}"])),
        ownInitiative: z.union([z.boolean(), z.stringbool()]).default(false).meta(fieldHelp(["`true` makes a proposed initiative for each ticket, with its title, description and labels, and puts the ticket in it. Defaults to `false`."])),
        state: StateType.default("backlog").meta(fieldHelp(["The kind of column they start in. Defaults to `backlog`."])),
        delegate: z.string().min(1).optional().meta(fieldHelp(["The member every ticket is delegated to, by username, such as `build-bot`. Left out, none."], ["build-bot"])),
      }),
      output: z.object({ issues: z.array(Issue) }),
      run: async ({ project, issues, labels, type, initiative, ownInitiative, state, delegate }, { key }) => {
        const p = await plan()
        // Resolved before any ticket is made, so an unknown member makes none.
        const proj = await p.project(project)
        // A ticket's own delegate wins over the list's.
        const delegates = issues.map(issue => issue.delegate ?? delegate).map(name => (name === undefined ? undefined : proj.memberId(name)))
        // Checked before any ticket is made, so a bad place makes none.
        issues.forEach((issue, index) => placed(issue.blockedBy, index, []))
        const listed = await p.list(project, {})
        const created: Issue[] = []
        // One at a time, so the board numbers them in the order given; each has a key of its own, so a retry makes only those still missing.
        for (const [index, issue] of issues.entries()) {
          const blockedBy = placed(issue.blockedBy, index, created.map(i => i.key))
          created.push(await create(p, project, state, { initiative, type, ...issue, blockedBy, labels: [...new Set([...labels, ...issue.labels])] }, `${key}:${index}`, listed, delegates[index], ownInitiative))
        }

        return { issues: created }
      },
    }),
  }
}
