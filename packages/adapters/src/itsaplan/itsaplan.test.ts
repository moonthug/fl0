import { afterEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NOT_STARTED, processMemory, type TriggerMemory } from "../adapter.ts"
import { resolvePlanConfig, unwrap } from "./client.ts"
import { fakePlan } from "./fake.test-helper.ts"
import { createItsaplan } from "./index.ts"
import { PRS_FRESH_MS, Plan } from "./plan.ts"
import { detailed, tickers } from "./triggers.ts"

function setup() {
  const fake = fakePlan()
  const adapter = createItsaplan({ client: async () => fake.client, onError: e => { throw e } })
  // Runs an op the way a store node does: string args through the op's input schema, result through its output.
  // The Adapter contract erases op types, so results are read loosely here.
  // Each call is its own node visit unless a test passes the key of an earlier one.
  let visit = 0
  const run = async (name: string, args: Record<string, string>, key = `run1:node:${visit++}`): Promise<any> => {
    const op = adapter.ops[name]!
    return op.output.parse(await op.run(op.input.parse(args), { key, signal: new AbortController().signal }))
  }
  return { fake, adapter, run, plan: new Plan(fake.client) }
}

describe("nextIssue", () => {
  it("takes the highest priority, then the oldest", async () => {
    const { fake, run } = setup()
    fake.add({ title: "old low", priority: "low" })
    fake.add({ title: "new high", priority: "high" })
    fake.add({ title: "old none" })
    fake.add({ title: "newer high", priority: "high" })
    const { issue } = await run("nextIssue", { project: "TST" })
    expect(issue).toMatchObject({ key: "TST-2", title: "new high", state: "unstarted", column: "Ready" })
  })

  it("skips blocked and parked issues, and issues outside the ready column", async () => {
    const { fake, run } = setup()
    const blocker = fake.add({ title: "blocker", columnId: 100, priority: "low" })
    const blocked = fake.add({ title: "blocked", priority: "urgent" })
    fake.block(blocker, blocked)
    fake.add({ title: "parked", priority: "urgent", labelIds: [201] })
    fake.add({ title: "started", priority: "urgent", columnId: 102 })
    fake.add({ title: "ready", priority: "medium" })
    expect((await run("nextIssue", { project: "TST" })).issue?.title).toBe("ready")
  })

  it("counts an issue whose blocker is done as unblocked", async () => {
    const { fake, run } = setup()
    const blocker = fake.add({ title: "blocker", columnId: 103 })
    const blocked = fake.add({ title: "was blocked", priority: "urgent" })
    fake.block(blocker, blocked)
    expect((await run("nextIssue", { project: "TST" })).issue?.title).toBe("was blocked")
  })

  it("returns null when the queue is empty", async () => {
    const { run } = setup()
    expect(await run("nextIssue", { project: "TST" })).toEqual({ issue: null })
  })

  it("with a delegate, offers only the issues handed to that member", async () => {
    const { fake, run } = setup()
    fake.add({ title: "nobody's", priority: "urgent" })
    fake.add({ title: "the person's", priority: "urgent", delegateUserId: "u-person" })
    fake.add({ title: "the bot's", delegateUserId: "u-bot" })
    expect((await run("nextIssue", { project: "TST", delegate: "fl0-bot" })).issue?.title).toBe("the bot's")
    expect((await run("nextIssue", { project: "TST", delegate: "@FL0-BOT" })).issue?.title).toBe("the bot's")
    expect((await run("nextIssue", { project: "TST" })).issue?.title).toBe("nobody's")
  })

  it("fails on a delegate who isn't a member", async () => {
    const { run } = setup()
    await expect(run("nextIssue", { project: "TST", delegate: "ghost" })).rejects.toThrow('no member "ghost"')
  })
})

describe("readyIssues", () => {
  it("reads the head of the queue in any state whole, in queue order, with its type and parent", async () => {
    const { fake, run } = setup()
    const milestone = fake.add({ title: "M3", columnId: 100, typeId: 300, delegateUserId: "u-bot" })
    fake.add({ title: "sub", columnId: 100, priority: "high", description: "After TST-9.", parent: { identifier: milestone.identifier }, delegateUserId: "u-bot" })
    fake.add({ title: "someone else's", columnId: 100, priority: "urgent" })
    fake.add({ title: "in Ready", delegateUserId: "u-bot" })

    const { issues } = await run("readyIssues", { project: "TST", delegate: "fl0-bot" })
    expect(issues).toMatchObject([
      { title: "sub", state: "backlog", description: "After TST-9.", parent: "TST-1" },
      { title: "M3", type: "Feature" },
    ])
    expect(issues[0].type).toBeUndefined()
    expect(issues[1].parent).toBeUndefined()
  })

  it("skips blocked and parked issues, like the queue", async () => {
    const { fake, run } = setup()
    const blocker = fake.add({ title: "blocker", columnId: 102 })
    fake.block(blocker, fake.add({ title: "blocked", columnId: 100 }))
    fake.add({ title: "parked", columnId: 100, labelIds: [201] })
    fake.add({ title: "free", columnId: 100 })
    expect((await run("readyIssues", { project: "TST" })).issues.map((i: any) => i.title)).toEqual(["free"])
  })

  it("reads at most limit issues, and cuts a long description", async () => {
    const { fake, run } = setup()
    fake.add({ title: "long", columnId: 100, priority: "high", description: "x".repeat(1600) })
    fake.add({ title: "second", columnId: 100 })
    const { issues } = await run("readyIssues", { project: "TST", limit: "1" })
    expect(issues).toHaveLength(1)
    expect(issues[0].description).toMatch(/^x{1500}\n\n\[… 100 more characters cut\]$/)
  })
})

describe("readIssue", () => {
  it("reads one issue by key, with the agent it's delegated to by username", async () => {
    const { fake, run } = setup()
    fake.add({ title: "the bot's", delegateUserId: "u-bot" })
    fake.add({ title: "a person's" })

    expect((await run("readIssue", { key: "TST-1" })).issue).toMatchObject({ key: "TST-1", title: "the bot's", delegate: "fl0-bot" })
    expect((await run("readIssue", { key: "TST-2" })).issue).not.toHaveProperty("delegate")
  })
})

describe("moveIssue", () => {
  it("moves to the leftmost column with the stateType, resolved from get_project", async () => {
    const { fake, run } = setup()
    fake.add({ title: "work me" })
    const { issue } = await run("moveIssue", { key: "TST-1", state: "started" })
    expect(issue).toMatchObject({ state: "started", column: "Blocked" })
    expect(fake.calls.find(c => c.tool === "update_issue")?.args).toEqual({ issueId: 1, columnId: 106 })
  })

  it("hands the issue to a member as it moves, by username", async () => {
    const { fake, run } = setup()
    fake.add({ title: "needs an answer", columnId: 102 })
    await run("moveIssue", { key: "TST-1", column: "Blocked", assignee: "alex" })
    expect(fake.calls.find(c => c.tool === "update_issue")?.args).toEqual({ issueId: 1, columnId: 106, assigneeUserId: "u-person" })
  })

  it("still assigns an issue already in the column, and does nothing once both match", async () => {
    const { fake, run } = setup()
    fake.add({ title: "parked", columnId: 106 })
    await run("moveIssue", { key: "TST-1", column: "Blocked", assignee: "alex" })
    await run("moveIssue", { key: "TST-1", column: "Blocked", assignee: "alex" })
    expect(fake.calls.filter(c => c.tool === "update_issue").map(c => c.args)).toEqual([{ issueId: 1, assigneeUserId: "u-person" }])
  })

  it("leaves an issue already in that state alone", async () => {
    const { fake, run } = setup()
    fake.add({ title: "busy", columnId: 102 })
    await run("moveIssue", { key: "TST-1", state: "started" })
    expect(fake.calls.some(c => c.tool === "update_issue")).toBe(false)
  })

  it("rejects a column name in place of a stateType", async () => {
    const { run } = setup()
    await expect(run("moveIssue", { key: "TST-1", state: "In Progress" })).rejects.toThrow()
  })

  it("moves to a column by name, past others that share its stateType", async () => {
    const { fake, run } = setup()
    fake.add({ title: "in review", columnId: 102 })
    const { issue } = await run("moveIssue", { key: "TST-1", column: "in review" })
    expect(issue).toMatchObject({ state: "started", column: "In Review" })
    expect(fake.calls.find(c => c.tool === "update_issue")?.args).toEqual({ issueId: 1, columnId: 105 })
  })

  it("leaves an issue already in the named column alone", async () => {
    const { fake, run } = setup()
    fake.add({ title: "waiting", columnId: 105 })
    await run("moveIssue", { key: "TST-1", column: "In Review" })
    expect(fake.calls.some(c => c.tool === "update_issue")).toBe(false)
  })

  it("moves only an issue in the column from names, and says whether it moved", async () => {
    const { fake, run } = setup()
    fake.add({ title: "answered", columnId: 106 })
    fake.add({ title: "already building", columnId: 102 })

    expect(await run("moveIssue", { key: "TST-1", state: "unstarted", from: "blocked" })).toMatchObject({ moved: true, issue: { column: "Ready" } })
    expect(await run("moveIssue", { key: "TST-2", state: "unstarted", from: "Blocked" })).toMatchObject({ moved: false, issue: { column: "In Progress" } })
    expect(fake.calls.filter(c => c.tool === "update_issue").map(c => c.args)).toEqual([{ issueId: 1, columnId: 101 }])
  })

  it("says it didn't move an issue already where it was sent", async () => {
    const { fake, run } = setup()
    fake.add({ title: "waiting", columnId: 105 })
    expect(await run("moveIssue", { key: "TST-1", column: "In Review" })).toMatchObject({ moved: false })
  })

  it("fails on a column the project doesn't have, or with neither state nor column", async () => {
    const { fake, run } = setup()
    fake.add({ title: "a" })
    await expect(run("moveIssue", { key: "TST-1", column: "QA" })).rejects.toThrow('no column "QA"')
    await expect(run("moveIssue", { key: "TST-1", state: "unstarted", from: "QA" })).rejects.toThrow('no column "QA"')
    await expect(run("moveIssue", { key: "TST-1" })).rejects.toThrow("needs a state or a column")
  })

  it("resolves get_project once per project", async () => {
    const { fake, run } = setup()
    fake.add({ title: "a" })
    await run("moveIssue", { key: "TST-1", state: "started" })
    await run("moveIssue", { key: "TST-1", state: "completed" })
    expect(fake.calls.filter(c => c.tool === "get_project")).toHaveLength(1)
  })
})

describe("comment, label, createIssue", () => {
  it("comments on an issue by key", async () => {
    const { fake, run } = setup()
    fake.add({ title: "a" })
    expect(await run("comment", { key: "TST-1", body: "Started by fl0." }, "run1:note:0")).toEqual({ commentId: 5000, key: "TST-1" })
    expect(fake.calls.at(-1)).toEqual({ tool: "add_comment", args: { issueId: 1, body: "Started by fl0.\n\n<!-- fl0:run1:note:0 -->" } })
  })

  it("returns the comment an earlier attempt with the same key posted, and posts nothing", async () => {
    const { fake, run } = setup()
    fake.add({ title: "a" })
    const first = await run("comment", { key: "TST-1", body: "Started by fl0." }, "run1:note:0")
    expect(await run("comment", { key: "TST-1", body: "Started by fl0." }, "run1:note:0")).toEqual(first)
    expect(fake.calls.filter(c => c.tool === "add_comment")).toHaveLength(1)
  })

  it("createIssue sent again with the same key returns the issue it made", async () => {
    const { fake, run } = setup()
    const first = await run("createIssue", { project: "TST", title: "New" }, "run1:make:0")
    expect(await run("createIssue", { project: "TST", title: "New" }, "run1:make:0")).toEqual(first)
    expect(fake.issues).toHaveLength(1)
    expect(await run("createIssue", { project: "TST", title: "New" }, "run1:make:1")).not.toEqual(first)
    expect(fake.issues).toHaveLength(2)
  })

  it("createIssues delegates every ticket to a member, and refuses one who isn't", async () => {
    const { fake, run } = setup()
    const { issues } = await run("createIssues", { project: "TST", issues: JSON.stringify([{ title: "One" }, { title: "Two" }]), delegate: "fl0-bot" })

    expect(issues.map((i: { delegate?: string }) => i.delegate)).toEqual(["fl0-bot", "fl0-bot"])
    expect(fake.issues.map(i => i.delegateUserId)).toEqual(["u-bot", "u-bot"])
    await expect(run("createIssues", { project: "TST", issues: JSON.stringify([{ title: "Three" }]), delegate: "nobody" })).rejects.toThrow(/no member "nobody"/)
    expect(fake.issues).toHaveLength(2)
  })

  it("createIssues delegates a ticket that names its own delegate, over the list's, and leaves one naming none to the list", async () => {
    const { fake, run } = setup()
    await run("createIssues", { project: "TST", issues: JSON.stringify([{ title: "Bot", delegate: "fl0-bot" }, { title: "Nobody" }]) })
    await run("createIssues", { project: "TST", issues: JSON.stringify([{ title: "Person", delegate: "alex" }, { title: "Bot too" }]), delegate: "fl0-bot" })
    await run("createIssue", { project: "TST", title: "One bot", delegate: "fl0-bot" })

    expect(fake.issues.map(i => [i.title, i.delegateUserId])).toEqual([["Bot", "u-bot"], ["Nobody", undefined], ["Person", "u-person"], ["Bot too", "u-bot"], ["One bot", "u-bot"]])
    await expect(run("createIssues", { project: "TST", issues: JSON.stringify([{ title: "Ghost", delegate: "nobody" }]) })).rejects.toThrow(/no member "nobody"/)
    expect(fake.issues).toHaveLength(5)
  })

  it("createIssues sent again with the same key makes only the issues it hadn't yet", async () => {
    const { fake, run } = setup()
    await run("createIssues", { project: "TST", issues: JSON.stringify([{ title: "One" }]) }, "run1:make:0")
    const { issues } = await run("createIssues", { project: "TST", issues: JSON.stringify([{ title: "One" }, { title: "Two" }]) }, "run1:make:0")
    expect(issues.map((i: { key: string }) => i.key)).toEqual(["TST-1", "TST-2"])
    expect(fake.issues).toHaveLength(2)
  })

  it("createIssues files a ticket blocked by an earlier one of the same list, named by its place", async () => {
    const { fake, run, plan } = setup()
    const { issues } = await run("createIssues", { project: "TST", state: "unstarted", issues: JSON.stringify([{ title: "A" }, { title: "B", blockedBy: ["#0"] }]) })
    const [a, b] = issues as { key: string }[]

    const linked = (await fake.client.call("get_issue", { issueId: fake.issues[1]!.id })) as { links: { kind: string; direction: string; issue: { identifier: string } }[] }
    expect(linked.links).toMatchObject([{ kind: "blocks", direction: "inward", issue: { identifier: a!.key } }])
    const { ready, skipped } = await plan.readyWithSkips("TST", "unstarted")
    expect(ready.map(i => i.key)).toEqual([a!.key])
    expect(skipped).toMatchObject([{ issue: { key: b!.key }, reason: { key: `blocked:${a!.key}` } }])
  })

  it("createIssue files a ticket blocked by an existing one, by key", async () => {
    const { fake, run } = setup()
    const first = fake.add({ title: "first" })
    await run("createIssue", { project: "TST", title: "second", blockedBy: "TST-1" } as never)

    expect(fake.calls.filter(c => c.tool === "link_issues").map(c => c.args)).toEqual([{ issueId: 2, targetIssueId: first.id, kind: "blocked_by" }])
  })

  it("refuses a list place that isn't an earlier ticket of the list, before making any", async () => {
    const { fake, run } = setup()
    await expect(run("createIssues", { project: "TST", issues: JSON.stringify([{ title: "A", blockedBy: ["#5"] }]) })).rejects.toThrow(/#5/)
    await expect(run("createIssues", { project: "TST", issues: JSON.stringify([{ title: "A", blockedBy: ["#0"] }]) })).rejects.toThrow(/#0/)
    await expect(run("createIssue", { project: "TST", title: "A", blockedBy: "#0" } as never)).rejects.toThrow(/#0/)
    expect(fake.issues).toHaveLength(0)
  })

  it("createIssues sent again with the same key links each ticket only once", async () => {
    const { fake, run } = setup()
    const list = JSON.stringify([{ title: "A" }, { title: "B", blockedBy: ["#0"] }])
    await run("createIssues", { project: "TST", issues: list }, "run1:make:0")
    await run("createIssues", { project: "TST", issues: list }, "run1:make:0")

    expect(fake.issues).toHaveLength(2)
    expect(fake.calls.filter(c => c.tool === "link_issues")).toHaveLength(1)
  })

  it("adds a paragraph to the end of a ticket's description once, and keeps what was there", async () => {
    const { fake, run } = setup()
    fake.add({ title: "a", description: "**Kind:** prompt\n\n<!-- fl0:run0:tickets:0 -->" })

    expect(await run("addToDescription", { key: "TST-1", text: "Version: widgets@4" })).toMatchObject({ added: true, issue: { key: "TST-1" } })
    expect(fake.issues[0]!.description).toBe("**Kind:** prompt\n\n<!-- fl0:run0:tickets:0 -->\n\nVersion: widgets@4")
    expect(await run("addToDescription", { key: "TST-1", text: "Version: widgets@4" })).toMatchObject({ added: false })
    expect(fake.calls.filter(c => c.tool === "update_issue")).toHaveLength(1)
  })

  it("adds a line that only starts like one already there, and a paragraph of several lines once", async () => {
    const { fake, run } = setup()
    fake.add({ title: "a", description: "Version: widgets@40" })

    expect(await run("addToDescription", { key: "TST-1", text: "Version: widgets@4" })).toMatchObject({ added: true })
    expect(await run("addToDescription", { key: "TST-1", text: "Tried:\n- once" })).toMatchObject({ added: true })
    expect(await run("addToDescription", { key: "TST-1", text: "Tried:\n- once" })).toMatchObject({ added: false })
    expect(fake.issues[0]!.description).toBe("Version: widgets@40\n\nVersion: widgets@4\n\nTried:\n- once")
  })

  it("gives a ticket with no description the paragraph alone", async () => {
    const { fake, run } = setup()
    fake.add({ title: "a" })

    await run("addToDescription", { key: "TST-1", text: "Version: widgets@4" })
    expect(fake.issues[0]!.description).toBe("Version: widgets@4")
  })

  it("sets a ticket's title, trimmed, and leaves one that already has it alone", async () => {
    const { fake, run } = setup()
    fake.add({ title: "Fix login", description: "kept" })

    expect(await run("setTitle", { key: "TST-1", title: " Fix sign-in " })).toMatchObject({ changed: true, issue: { key: "TST-1", title: "Fix sign-in" } })
    expect(await run("setTitle", { key: "TST-1", title: "Fix sign-in" })).toMatchObject({ changed: false, issue: { title: "Fix sign-in" } })
    expect(fake.calls.filter(c => c.tool === "update_issue").map(c => c.args)).toEqual([{ issueId: 1, title: "Fix sign-in" }])
    await expect(run("setTitle", { key: "TST-1", title: " " })).rejects.toThrow()
  })

  it("adds and removes labels by name, keeping the others", async () => {
    const { fake, run } = setup()
    fake.add({ title: "a", labelIds: [200, 201] })
    const { issue } = await run("label", { key: "TST-1", add: "Adapters", remove: "parked" })
    expect(issue.labels).toEqual(["engine", "adapters"])
  })

  it("fails on an unknown label instead of dropping it", async () => {
    const { fake, run } = setup()
    fake.add({ title: "a" })
    await expect(run("label", { key: "TST-1", add: "nope" })).rejects.toThrow(/no label "nope"/)
  })

  it("creates an issue in the backlog by default, with labels and type by name", async () => {
    const { fake, run } = setup()
    const { issue } = await run("createIssue", { project: "TST", title: "New", labels: "engine, adapters", type: "feature", priority: "high" })
    expect(issue).toMatchObject({ key: "TST-1", state: "backlog", labels: ["engine", "adapters"], priority: "high" })
    expect(fake.calls.at(-1)?.args).toMatchObject({ columnId: 100, labelIds: [200, 202], typeId: 300 })
  })

  it("creates into another state when asked", async () => {
    const { run } = setup()
    expect((await run("createIssue", { project: "TST", title: "New", state: "unstarted" })).issue.column).toBe("Ready")
  })
})

describe("initiatives", () => {
  const ideas = JSON.stringify([{ title: "Replay", description: "Why." }, { title: "Fork" }])

  it("puts each new ticket in a proposed initiative of its own when asked, and a retry makes none again", async () => {
    const { fake, run } = setup()
    const args = { project: "TST", issues: ideas, labels: "research", type: "Research", ownInitiative: "true" }
    const { issues } = await run("createIssues", args, "one-visit")
    await run("createIssues", args, "one-visit")

    expect(fake.initiatives.map(i => [i.title, i.status, i.labelIds])).toEqual([["Replay", "proposed", [203]], ["Fork", "proposed", [203]]])
    expect(issues).toMatchObject([{ initiative: 700, type: "Research" }, { initiative: 701, type: "Research" }])
    expect(fake.issues).toHaveLength(2)
  })

  it("reuses the initiative of an attempt that failed before it made the ticket", async () => {
    const { fake, run } = setup()
    const call = fake.client.call
    let failed = false
    fake.client.call = async (tool, args) => {
      if (tool === "create_issue" && !failed) {
        failed = true
        throw new Error("down")
      }
      return call(tool, args)
    }
    const args = { project: "TST", issues: ideas, ownInitiative: "true" }
    await expect(run("createIssues", args, "one-visit")).rejects.toThrow("down")
    await run("createIssues", args, "one-visit")

    expect(fake.initiatives.map(i => i.title)).toEqual(["Replay", "Fork"])
  })

  it("makes no initiative for a ticket it can't make", async () => {
    const { fake, run } = setup()
    await expect(run("createIssues", { project: "TST", issues: ideas, labels: "nope", ownInitiative: "true" })).rejects.toThrow(/no label "nope"/)
    expect(fake.initiatives).toEqual([])
  })

  it("puts new tickets in the initiative named", async () => {
    const { run } = setup()
    expect((await run("createIssues", { project: "TST", issues: ideas, initiative: "42" })).issues).toMatchObject([{ initiative: 42 }, { initiative: 42 }])
  })

  it("sets the status of a ticket's initiative, and makes one for a ticket in none only when asked", async () => {
    const { fake, run } = setup()
    fake.add({ title: "Replay", description: "Why." })

    expect(await run("setInitiativeStatus", { key: "TST-1", status: "canceled" })).toEqual({ initiative: null })
    expect(await run("setInitiativeStatus", { key: "TST-1", status: "active", create: "true" })).toEqual({ initiative: { id: 700, title: "Replay", status: "active" } })
    expect(await run("setInitiativeStatus", { key: "TST-1", status: "canceled" })).toEqual({ initiative: { id: 700, title: "Replay", status: "canceled" } })
    expect(fake.initiatives).toMatchObject([{ status: "canceled" }])
  })
})

describe("archiveIssue, moveIssues, attachImages", () => {
  it("archives a ticket once, and lists it only when asked for archived ones", async () => {
    const { fake, run } = setup()
    fake.add({ title: "gone" })

    expect(await run("archiveIssue", { key: "TST-1" })).toEqual({ key: "TST-1", archived: true })
    expect(await run("archiveIssue", { key: "TST-1" })).toEqual({ key: "TST-1", archived: false })
    expect((await run("listIssues", { project: "TST" })).issues).toEqual([])
    expect((await run("listIssues", { project: "TST", archived: "true" })).issues).toMatchObject([{ title: "gone" }])
  })

  it("moves the tickets named, leaves one that has moved on, and moves none when a key is wrong", async () => {
    const { fake, run } = setup()
    const [a, b] = [fake.add({ title: "a", columnId: 100 }), fake.add({ title: "b", columnId: 102 })]

    await expect(run("moveIssues", { keys: "TST-1,TST-9", state: "unstarted" })).rejects.toThrow()
    expect(a.columnId).toBe(100)
    expect((await run("moveIssues", { keys: "TST-1,TST-2", state: "unstarted", from: "Ideas" })).moved).toEqual(["TST-1"])
    expect([a.columnId, b.columnId]).toEqual([101, 102])
  })

  it("attaches a folder's images once, and a redrawn one again", async () => {
    const { fake, run } = setup()
    fake.add({ title: "a" })
    const dir = mkdtempSync(join(tmpdir(), "fl0-images-"))
    writeFileSync(join(dir, "A.png"), "one")
    writeFileSync(join(dir, "notes.txt"), "not an image")

    const { images } = await run("attachImages", { key: "TST-1", dir })
    await run("attachImages", { key: "TST-1", dir })
    expect(fake.attachments).toMatchObject([{ contentType: "image/png", contentBase64: Buffer.from("one").toString("base64") }])
    expect(images).toEqual([{ name: "A", url: fake.attachments[0]!.url }])

    writeFileSync(join(dir, "A.png"), "two")
    await run("attachImages", { key: "TST-1", dir })
    expect(fake.attachments).toHaveLength(2)
    rmSync(dir, { recursive: true })
  })
})

describe("listIssues, createIssues", () => {
  it("lists a project's issues without archived ones, and by state when asked", async () => {
    const { fake, run } = setup()
    fake.add({ title: "backlog", columnId: 100, labelIds: [200] })
    fake.add({ title: "ready" })
    fake.add({ title: "gone", archived: true })

    expect((await run("listIssues", { project: "TST" })).issues.map((i: any) => i.title)).toEqual(["backlog", "ready"])
    expect((await run("listIssues", { project: "TST", state: "backlog" })).issues).toMatchObject([{ title: "backlog", labels: ["engine"] }])
  })

  it("lists only the issues with a label when asked, with a state too, and none for a label nothing has", async () => {
    const { fake, run } = setup()
    fake.add({ title: "past experiment", columnId: 103, labelIds: [206] })
    fake.add({ title: "idea", columnId: 100, labelIds: [206, 200] })
    fake.add({ title: "other idea", columnId: 100, labelIds: [200] })
    fake.add({ title: "archived experiment", labelIds: [206], archived: true })

    expect((await run("listIssues", { project: "TST", label: "self-improvement" })).issues.map((i: any) => i.title)).toEqual(["past experiment", "idea"])
    expect((await run("listIssues", { project: "TST", label: "self-improvement", state: "backlog" })).issues.map((i: any) => i.title)).toEqual(["idea"])
    expect((await run("listIssues", { project: "TST", label: "nobody-uses-this" })).issues).toEqual([])
  })

  it("leaves out who each issue is handed to when asked to be anonymous", async () => {
    const { fake, run } = setup()
    fake.add({ title: "handed over", delegateUserId: "u-person" })

    expect((await run("listIssues", { project: "TST" })).issues[0]).toMatchObject({ delegate: "alex" })
    expect((await run("listIssues", { project: "TST", anonymous: "true" })).issues[0]).not.toHaveProperty("delegate")
  })

  it("reads each listed issue whole when asked, with its description and comments, and no comment author when anonymous", async () => {
    const { fake, run } = setup()
    const issue = fake.add({ title: "experiment", labelIds: [206], description: "Version: widgets@4" })
    fake.add({ title: "other", description: "not this one" })
    fake.comment(issue, "Measured: widgets@3")

    expect((await run("listIssues", { project: "TST", label: "self-improvement" })).issues[0]).not.toHaveProperty("description")
    const [whole] = (await run("listIssues", { project: "TST", label: "self-improvement", whole: "true" })).issues
    expect(whole).toMatchObject({ title: "experiment", description: "Version: widgets@4", comments: [{ author: "alex", body: "Measured: widgets@3" }] })
    const [anonymous] = (await run("listIssues", { project: "TST", label: "self-improvement", whole: "true", anonymous: "true" })).issues
    expect(anonymous.comments).toMatchObject([{ author: null, body: "Measured: widgets@3" }])
  })

  it("gives when a ticket was completed, which a later comment doesn't move, listed or read whole", async () => {
    const { fake, run } = setup()
    const issue = fake.add({ title: "fix", labelIds: [206] })
    fake.add({ title: "open", labelIds: [206] })
    await run("moveIssue", { key: issue.identifier, state: "completed" })
    const { completedAt } = (await run("listIssues", { project: "TST", label: "self-improvement" })).issues[0]
    expect(completedAt).toEqual(expect.any(String))
    fake.comment(issue, "Looks good")

    const [listed, open] = (await run("listIssues", { project: "TST", label: "self-improvement" })).issues
    expect(listed.completedAt).toBe(completedAt)
    expect(listed.updatedAt > completedAt).toBe(true)
    expect(open).not.toHaveProperty("completedAt")
    expect((await run("listIssues", { project: "TST", label: "self-improvement", whole: "true" })).issues[0].completedAt).toBe(completedAt)
  })

  it("creates a JSON list of issues in the backlog, in order, with shared labels on top of their own", async () => {
    const { run } = setup()
    const issues = JSON.stringify([
      { title: "One", description: "First", labels: ["engine"] },
      { title: "Two", type: "feature", priority: "low" },
    ])
    const { issues: created } = await run("createIssues", { project: "TST", issues, labels: "adapters" })

    expect(created).toMatchObject([
      { key: "TST-1", title: "One", description: "First", state: "backlog", labels: ["engine", "adapters"] },
      { key: "TST-2", title: "Two", state: "backlog", labels: ["adapters"], priority: "low" },
    ])
  })

  it("creates nothing for an empty list", async () => {
    const { run } = setup()

    expect((await run("createIssues", { project: "TST", issues: "[]" })).issues).toEqual([])
  })

  it("rejects a list that isn't JSON, or an issue with no title", async () => {
    const { adapter } = setup()
    const input = adapter.ops.createIssues!.input

    expect(input.safeParse({ project: "TST", issues: "One, Two" }).error?.issues[0]?.message).toMatch(/JSON array/)
    expect(input.safeParse({ project: "TST", issues: JSON.stringify([{ description: "no title" }]) }).success).toBe(false)
  })
})

describe("triggers", () => {
  it("issue.ready fires for an issue that becomes ready after the first poll", async () => {
    const { fake, plan } = setup()
    fake.add({ title: "already there" })
    const tick = tickers["issue.ready"](plan, { project: "TST", state: "unstarted" })
    expect(await tick()).toEqual([])
    const fresh = fake.add({ title: "fresh" })
    const unparked = fake.add({ title: "parked", labelIds: [201] })
    expect((await tick()).map(p => p.issue.title)).toEqual(["fresh"])
    expect(await tick()).toEqual([])
    await plan.client.call("update_issue", { issueId: unparked.id, labelIds: [] })
    expect((await tick()).map(p => p.issue.title)).toEqual(["parked"])
    await plan.client.call("update_issue", { issueId: fresh.id, columnId: 102 })
    expect(await tick()).toEqual([])
  })

  it("issue.labelled fires when the label is added", async () => {
    const { fake, plan } = setup()
    const issue = fake.add({ title: "a" })
    const tick = tickers["issue.labelled"](plan, { project: "TST", label: "engine" })
    expect(await tick()).toEqual([])
    await plan.client.call("update_issue", { issueId: issue.id, labelIds: [200] })
    expect(await tick()).toMatchObject([{ issue: { key: "TST-1" }, label: "engine" }])
    expect(await tick()).toEqual([])
  })

  it("issue.commented fires once per new comment", async () => {
    const { fake, plan } = setup()
    fake.syncClock()
    const issue = fake.add({ title: "a" })
    await fake.comment(issue, "before")
    const tick = tickers["issue.commented"](plan, { project: "TST" })
    expect(await tick()).toEqual([])
    await fake.comment(issue, "hello")
    const fired = await tick()
    // "before" falls inside the minute of overlap, so the first poll can't tell it from a new one; it fires too.
    expect(fired.map(p => p.comment.body)).toContain("hello")
    expect(fired[0]?.issue.key).toBe("TST-1")
    expect(await tick()).toEqual([])
  })

  it("issue.ready with a delegate fires when an issue is handed to that member", async () => {
    const { fake, plan } = setup()
    const tick = tickers["issue.ready"](plan, { project: "TST", state: "unstarted", delegate: "fl0-bot" })
    expect(await tick()).toEqual([])
    const later = fake.add({ title: "not handed over yet" })
    fake.add({ title: "handed over", delegateUserId: "u-bot" })
    expect((await tick()).map(p => p.issue.title)).toEqual(["handed over"])
    await plan.client.call("update_issue", { issueId: later.id, delegateUserId: "u-bot" })
    expect((await tick()).map(p => p.issue.title)).toEqual(["not handed over yet"])
  })

  it("issue.ready with a type fires only for tickets of that type", async () => {
    const { fake, plan } = setup()
    const tick = tickers["issue.ready"](plan, { project: "TST", state: "unstarted", type: "bug" })
    expect(await tick()).toEqual([])
    fake.add({ title: "a feature", typeId: 300 })
    fake.add({ title: "a bug", typeId: 301 })
    fake.add({ title: "no type" })

    expect((await tick()).map(p => p.issue.title)).toEqual(["a bug"])
  })

  it("leaves out tickets of the excepted type from the queue, and from readyIssues", async () => {
    const { fake, plan, run } = setup()
    fake.add({ title: "a question", typeId: 302 })
    fake.add({ title: "no type" })
    const tick = tickers["queue.poll"](plan, { project: "TST", state: "unstarted", exceptType: "research", reviewColumn: "In Review" })

    expect((await tick()).map(p => p.issue.title)).toEqual(["no type"])
    expect((await run("readyIssues", { project: "TST", state: "unstarted", exceptType: "Research" })).issues.map((i: any) => i.title)).toEqual(["no type"])
    await expect(plan.ready("TST", "unstarted", undefined, undefined, "Reserch")).rejects.toThrow("Reserch")
  })

  it("issue.ready fails on a type the project doesn't have", async () => {
    const { plan } = setup()

    await expect(tickers["issue.ready"](plan, { project: "TST", state: "unstarted", type: "Bgu" })()).rejects.toThrow("Bgu")
  })

  it("issue.created fires once for a ticket created after the first poll, not for an older one edited", async () => {
    const { fake, plan } = setup()
    fake.syncClock()
    const old = fake.add({ title: "old" })
    const tick = tickers["issue.created"](plan, { project: "TST" })
    expect(await tick()).toEqual([])
    fake.add({ title: "new" })
    await plan.client.call("update_issue", { issueId: old.id, columnId: 102 })
    expect((await tick()).map(p => p.issue.title)).toEqual(["new"])
    expect(await tick()).toEqual([])
  })

  it("issue.created with a label fires only for a ticket created with it", async () => {
    const { fake, plan } = setup()
    fake.syncClock()
    const tick = tickers["issue.created"](plan, { project: "TST", label: "engine" })
    expect(await tick()).toEqual([])
    fake.add({ title: "with", labelIds: [200] })
    const without = fake.add({ title: "without" })
    expect((await tick()).map(p => p.issue.title)).toEqual(["with"])
    await plan.client.call("update_issue", { issueId: without.id, labelIds: [200] })
    expect(await tick()).toEqual([])
  })

  it("issue.moved fires when a ticket enters the column, again after it leaves and comes back, and not for one already there", async () => {
    const { fake, plan } = setup()
    fake.syncClock()
    const there = fake.add({ title: "there", columnId: 105 })
    const moving = fake.add({ title: "moving", columnId: 102 })
    const tick = tickers["issue.moved"](plan, { project: "TST", column: "in review" })
    expect(await tick()).toEqual([])
    await plan.client.call("update_issue", { issueId: there.id, labelIds: [200] })
    await plan.client.call("update_issue", { issueId: moving.id, columnId: 105 })
    expect(await tick()).toMatchObject([{ issue: { title: "moving", column: "In Review", state: "started" } }])
    expect(await tick()).toEqual([])
    await plan.client.call("update_issue", { issueId: moving.id, columnId: 102 })
    expect(await tick()).toEqual([])
    await plan.client.call("update_issue", { issueId: moving.id, columnId: 105 })
    expect((await tick()).map(p => p.issue.title)).toEqual(["moving"])
  })

  it("issue.moved by state counts any column of that kind, and a new ticket created straight into one", async () => {
    const { fake, plan } = setup()
    fake.syncClock()
    const a = fake.add({ title: "a" })
    const tick = tickers["issue.moved"](plan, { project: "TST", state: "canceled" })
    expect(await tick()).toEqual([])
    await plan.client.call("update_issue", { issueId: a.id, columnId: 103 })
    fake.add({ title: "dropped at once", columnId: 104 })
    expect((await tick()).map(p => p.issue.title)).toEqual(["dropped at once"])
  })

  it("issue.moved takes state or column, not both or neither", () => {
    const { adapter } = setup()
    const config = adapter.triggers["issue.moved"]!.config
    expect(() => config.parse({ project: "TST" })).toThrow(/state or column/)
    expect(() => config.parse({ project: "TST", state: "completed", column: "Shipped" })).toThrow(/state or column/)
    expect(config.parse({ project: "TST", state: "completed" })).toEqual({ project: "TST", state: "completed" })
  })

  it("issue.assigned fires when a ticket is assigned to the member, once, and not for one assigned before", async () => {
    const { fake, plan } = setup()
    fake.syncClock()
    fake.add({ title: "before", assigneeUserId: "u-person" })
    const a = fake.add({ title: "a" })
    const b = fake.add({ title: "b" })
    const tick = tickers["issue.assigned"](plan, { project: "TST", role: "assignee", to: "alex" })
    expect(await tick()).toEqual([])
    await plan.client.call("update_issue", { issueId: a.id, assigneeUserId: "u-person" })
    await plan.client.call("update_issue", { issueId: b.id, assigneeUserId: "u-bot" })
    expect(await tick()).toMatchObject([{ issue: { title: "a" }, member: "alex", role: "assignee" }])
    await plan.client.call("update_issue", { issueId: a.id, labelIds: [200] })
    expect(await tick()).toEqual([])
  })

  it("issue.assigned as delegate watches who a ticket is handed to, and to anyone when to is left out", async () => {
    const { fake, plan } = setup()
    fake.syncClock()
    const a = fake.add({ title: "a" })
    const tick = tickers["issue.assigned"](plan, { project: "TST", role: "delegate" })
    expect(await tick()).toEqual([])
    await plan.client.call("update_issue", { issueId: a.id, assigneeUserId: "u-person" })
    expect(await tick()).toEqual([])
    await plan.client.call("update_issue", { issueId: a.id, delegateUserId: "u-bot" })
    expect(await tick()).toMatchObject([{ issue: { title: "a", delegate: "fl0-bot" }, member: "fl0-bot", role: "delegate" }])
  })

  it("queue.poll offers the head of the queue every poll", async () => {
    const { fake, plan } = setup()
    const tick = tickers["queue.poll"](plan, { project: "TST", state: "unstarted", reviewColumn: "In Review" })
    expect(await tick()).toEqual([])
    fake.add({ title: "a" })
    expect((await tick())[0]?.issue.title).toBe("a")
    expect((await tick())[0]?.issue.title).toBe("a")
  })

  describe("watch", () => {
    afterEach(() => vi.useRealTimers())

    it("polls on its interval, fires validated payloads and stops when unsubscribed", async () => {
      vi.useFakeTimers()
      const { fake, adapter } = setup()
      const fired: unknown[] = []
      const stop = adapter.triggers["issue.ready"]!.watch({ project: "TST", intervalSec: "5" }, p => void fired.push(p))
      await vi.advanceTimersByTimeAsync(0)
      fake.add({ title: "new", description: "What is wanted, and how to tell it is done." })
      await vi.advanceTimersByTimeAsync(5000)
      expect(fired).toMatchObject([{ issue: { title: "new", state: "unstarted", description: "What is wanted, and how to tell it is done." } }])
      stop()
      fake.add({ title: "after stop" })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(fired).toHaveLength(1)
    })

    it("fires a ticket's comments with it, oldest first, so an answer follows its question", async () => {
      vi.useFakeTimers()
      const { fake, adapter } = setup()
      const issue = fake.add({ title: "asks", columnId: 100 })
      const question = await fake.comment(issue, "Which column?", { author: "fl0" }) as any
      const answer = await fake.comment(issue, "The Ready one.", { author: "sam", replyToId: question.id }) as any
      const fired: any[] = []
      const stop = adapter.triggers["issue.ready"]!.watch({ project: "TST", intervalSec: "5" }, p => void fired.push(p))
      await vi.advanceTimersByTimeAsync(0)
      await fake.client.call("update_issue", { issueId: issue.id, columnId: 101 })
      await vi.advanceTimersByTimeAsync(5000)
      stop()
      expect(fired[0].issue.comments).toEqual([
        { author: "fl0", body: "Which column?", replyTo: null, createdAt: question.createdAt },
        { author: "sam", body: "The Ready one.", replyTo: question.id, createdAt: answer.createdAt },
      ])
    })

    it("fires only the newest 30 comments, oldest first", async () => {
      vi.useFakeTimers()
      const { fake, adapter } = setup()
      const issue = fake.add({ title: "long thread", columnId: 100 })
      for (let n = 1; n <= 35; n++) await fake.comment(issue, `comment ${n}`)
      const fired: any[] = []
      const stop = adapter.triggers["issue.ready"]!.watch({ project: "TST", intervalSec: "5" }, p => void fired.push(p))
      await vi.advanceTimersByTimeAsync(0)
      await fake.client.call("update_issue", { issueId: issue.id, columnId: 101 })
      await vi.advanceTimersByTimeAsync(5000)
      stop()
      const bodies = fired[0].issue.comments.map((c: any) => c.body)
      expect(bodies).toHaveLength(30)
      expect(bodies[0]).toBe("comment 6")
      expect(bodies[29]).toBe("comment 35")
    })
    it("reports poll errors without stopping", async () => {
      vi.useFakeTimers()
      const fake = fakePlan()
      const errors: string[] = []
      const adapter = createItsaplan({ client: async () => fake.client, onError: (t, e) => errors.push(`${t}: ${(e as Error).message}`) })
      const stop = adapter.triggers["queue.poll"]!.watch({ project: "NOPE" }, () => {})
      await vi.advanceTimersByTimeAsync(30_000)
      stop()
      expect(errors.length).toBe(2)
      expect(errors[0]).toMatch(/^queue.poll: .*404/)
    })
  })
})

describe("detailed", () => {
  it("cuts a long comment to 2,000 characters and says how much was left out", async () => {
    const { fake, plan } = setup()
    const issue = fake.add({ title: "a" })
    const long = "x".repeat(1999) + "y" + "z".repeat(500)
    await fake.comment(issue, long)
    const { issue: whole } = await detailed(plan, { issue: (await plan.ready("TST", "unstarted"))[0]! })
    const body = whole.comments![0]!.body
    expect(body.startsWith(long.slice(0, 2000))).toBe(true)
    expect(body.slice(2000)).not.toContain("z")
    expect(body).toMatch(/500 more characters cut/)
    expect(body).not.toHaveLength(2500)
  })

  it("gives an issue with no comments an empty list", async () => {
    const { fake, plan } = setup()
    fake.add({ title: "quiet" })
    const { issue } = await detailed(plan, { issue: (await plan.ready("TST", "unstarted"))[0]! })
    expect(issue.comments).toEqual([])
  })

  it("leaves list ops without comments, and without the calls to fetch them", async () => {
    const { fake, run, plan } = setup()
    const issue = fake.add({ title: "a" })
    await fake.comment(issue, "hello")
    fake.calls.length = 0
    const next = await run("nextIssue", { project: "TST" })
    const listed = await run("listIssues", { project: "TST" })
    const ready = await plan.ready("TST", "unstarted")
    expect(next.issue.comments).toBeUndefined()
    expect(listed.issues[0].comments).toBeUndefined()
    expect(ready[0]!.comments).toBeUndefined()
    expect(fake.calls.map(c => c.tool)).not.toContain("list_issue_activity")
  })
})

describe("issue.queue", () => {
  afterEach(() => vi.useRealTimers())

  // Watches the queue with runs the test ends by key; `fire` answers undefined for keys in `busy`.
  function queue(config: Record<string, string>, busy = new Set<string>()) {
    vi.useFakeTimers()
    const fake = fakePlan()
    const logs: string[] = []
    const adapter = createItsaplan({
      client: async () => fake.client, onError: e => { throw e }, log: line => logs.push(line),
    })
    const fired: any[] = []
    const ends = new Map<string, () => void>()
    const watch = (more: Record<string, string> = {}, memory?: TriggerMemory) => adapter.triggers["issue.queue"]!.watch(adapter.triggers["issue.queue"]!.config.parse({ project: "TST", ...config, ...more }), p => {
      const key = (p as any).issue.key as string
      if (busy.has(key)) return undefined
      fired.push(p)
      return new Promise<void>(resolve => ends.set(key, resolve))
    }, memory)
    const end = async (key: string) => {
      ends.get(key)!()
      await vi.advanceTimersByTimeAsync(0)
    }
    return { fake, logs, fired, watch, end, keys: () => fired.map(p => p.issue.key) }
  }

  it("with a delegate, asks each column for that agent's tickets and says nothing of anyone else's", async () => {
    vi.useFakeTimers()
    const fake = fakePlan()
    const adapter = createItsaplan({ client: async () => fake.client, onError: e => { throw e }, log: () => {} })
    const skips: string[] = []
    const memory = { ...processMemory(), skipped: (ticket: string) => skips.push(ticket) }
    fake.add({ title: "the person's", delegateUserId: "u-person" })
    const fired: string[] = []
    const trigger = adapter.triggers["issue.queue"]!
    const stop = trigger.watch(trigger.config.parse({ project: "TST", delegate: "fl0-bot" }), p => { fired.push((p as any).issue.key); return undefined }, memory)
    await vi.advanceTimersByTimeAsync(0)

    const columnCalls = fake.calls.filter(c => c.tool === "list_issues" && c.args.columnId !== undefined)
    expect(columnCalls.length).toBeGreaterThan(0)
    for (const c of columnCalls) expect(c.args.delegateUserId).toBe("u-bot")
    expect(fired).toEqual([])
    expect(skips).toEqual([])
    stop()
  })

  it("says once why it skipped a ticket: blocked or held by a label", async () => {
    vi.useFakeTimers()
    const fake = fakePlan()
    const adapter = createItsaplan({ client: async () => fake.client, onError: e => { throw e }, log: () => {} })
    const skips: string[] = []
    const memory = { ...processMemory(), skipped: (ticket: string, reason: { key: string; text: string }) => skips.push(`${ticket} ${reason.key}: ${reason.text}`) }
    fake.add({ title: "the person's", delegateUserId: "u-person" })
    const blocker = fake.add({ title: "blocker", columnId: 102, delegateUserId: "u-bot" })
    fake.block(blocker, fake.add({ title: "blocked", delegateUserId: "u-bot" }))
    fake.add({ title: "parked", labelIds: [201], delegateUserId: "u-bot" })
    const trigger = adapter.triggers["issue.queue"]!
    const stop = trigger.watch(trigger.config.parse({ project: "TST", delegate: "fl0-bot" }), () => undefined, memory)
    await vi.advanceTimersByTimeAsync(0)

    expect(skips.sort()).toEqual([
      "TST-3 blocked:TST-2: blocked by TST-2 (open)",
      "TST-4 label:parked: held by the label Parked",
    ])
    stop()
  })

  it("still fires the ready ticket when a blocked ticket's blockers can't be read, and reads them again next poll", async () => {
    vi.useFakeTimers()
    const fake = fakePlan()
    let failing = true
    const client = { ...fake.client, call: async (tool: string, args: Record<string, unknown>) => {
      if (tool === "get_issue" && failing) throw new Error("itsaplan get_issue failed (503): unavailable")
      return fake.client.call(tool, args)
    } }
    const adapter = createItsaplan({ client: async () => client as typeof fake.client, onError: e => { throw e }, log: () => {} })
    const skips: string[] = []
    const memory = { ...processMemory(), skipped: (ticket: string, reason: { key: string; text: string }) => skips.push(`${ticket} ${reason.key}: ${reason.text}`) }
    const blocker = fake.add({ title: "blocker", columnId: 102, delegateUserId: "u-bot" })
    fake.block(blocker, fake.add({ title: "blocked", delegateUserId: "u-bot" }))
    fake.add({ title: "ready", delegateUserId: "u-bot" })
    const fired: string[] = []
    const trigger = adapter.triggers["issue.queue"]!
    const stop = trigger.watch(trigger.config.parse({ project: "TST", delegate: "fl0-bot" }), p => { fired.push((p as any).issue.key); return undefined }, memory)
    await vi.advanceTimersByTimeAsync(0)

    expect(fired).toEqual(["TST-3"])
    expect(skips).toEqual(["TST-2 blocked: blocked by an open ticket"])

    failing = false
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(skips).toContain("TST-2 blocked:TST-1: blocked by TST-1 (open)")
    stop()
  })

  it("decides a ready ticket the same way with or without a skip recorder, and reads no blockers without one", async () => {
    vi.useFakeTimers()
    const fake = fakePlan()
    const adapter = createItsaplan({ client: async () => fake.client, onError: e => { throw e }, log: () => {} })
    const blocker = fake.add({ title: "blocker", columnId: 102, delegateUserId: "u-bot" })
    fake.block(blocker, fake.add({ title: "blocked", delegateUserId: "u-bot" }))
    fake.add({ title: "parked", labelIds: [201], delegateUserId: "u-bot" })
    fake.add({ title: "ready", delegateUserId: "u-bot" })
    const trigger = adapter.triggers["issue.queue"]!
    const config = trigger.config.parse({ project: "TST", delegate: "fl0-bot" })
    const fire = (into: string[]) => (p: unknown) => { into.push((p as any).issue.key); return undefined }

    const plain: string[] = []
    const stopPlain = trigger.watch(config, fire(plain), processMemory())
    await vi.advanceTimersByTimeAsync(0)
    stopPlain()
    expect(fake.calls.filter(c => c.tool === "get_issue")).toEqual([])

    const recorded: string[] = []
    const stopRecorded = trigger.watch(config, fire(recorded), { ...processMemory(), skipped: () => {} })
    await vi.advanceTimersByTimeAsync(0)
    stopRecorded()

    expect(plain).toEqual(["TST-4"])
    expect(recorded).toEqual(plain)
  })

  it("reads a blocked ticket's blockers once while it stays blocked, not on every poll", async () => {
    vi.useFakeTimers()
    const fake = fakePlan()
    const adapter = createItsaplan({ client: async () => fake.client, onError: e => { throw e }, log: () => {} })
    const memory = { ...processMemory(), skipped: () => {} }
    const blocker = fake.add({ title: "blocker", columnId: 102, delegateUserId: "u-bot" })
    fake.block(blocker, fake.add({ title: "blocked", delegateUserId: "u-bot" }))
    const trigger = adapter.triggers["issue.queue"]!
    const stop = trigger.watch(trigger.config.parse({ project: "TST", delegate: "fl0-bot" }), () => undefined, memory)
    const lookups = () => fake.calls.filter(c => c.tool === "get_issue").length
    await vi.advanceTimersByTimeAsync(0)
    const first = lookups()
    expect(first).toBeGreaterThan(0)
    const lists = fake.calls.filter(c => c.tool === "list_issues").length

    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(fake.calls.filter(c => c.tool === "list_issues").length).toBeGreaterThan(lists)
    expect(lookups()).toBe(first)

    // Read again now and then, so a blocker that closed while another still blocks gives the new reason.
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(lookups()).toBeGreaterThan(first)
    stop()
  })

  it("works tickets already in Todo at start, in priority then age order", async () => {
    const q = queue({ concurrency: "3" })
    q.fake.add({ title: "old low", priority: "low" })
    q.fake.add({ title: "high", priority: "high", description: "The whole ticket." })
    q.fake.add({ title: "none" })
    q.watch()
    await vi.advanceTimersByTimeAsync(0)
    expect(q.keys()).toEqual(["TST-2", "TST-1", "TST-3"])
    expect(q.fired[0].issue.description).toBe("The whole ticket.")
    expect(q.fired[0].issue.comments).toEqual([])
  })

  it("with concurrency 1, the next ticket waits until the run ends, then goes straight away", async () => {
    const q = queue({})
    q.fake.add({ title: "a" })
    q.fake.add({ title: "b" })
    q.watch()
    await vi.advanceTimersByTimeAsync(0)
    expect(q.keys()).toEqual(["TST-1"])
    await q.fake.client.call("update_issue", { issueId: 1, columnId: 102 })
    await q.end("TST-1")
    expect(q.keys()).toEqual(["TST-1", "TST-2"])
  })

  it("skips a blocked ticket until its blocker is done, and a parked one", async () => {
    const q = queue({ intervalSec: "10" })
    const blocker = q.fake.add({ title: "blocker", columnId: 102 })
    const blocked = q.fake.add({ title: "blocked", priority: "urgent" })
    q.fake.block(blocker, blocked)
    q.fake.add({ title: "parked", priority: "urgent", labelIds: [201] })
    q.watch()
    await vi.advanceTimersByTimeAsync(0)
    expect(q.fired).toEqual([])
    await q.fake.client.call("update_issue", { issueId: blocker.id, columnId: 103 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(q.keys()).toEqual(["TST-2"])
  })

  it("looks again at an empty Todo only after intervalSec, which defaults to 60", async () => {
    const q = queue({})
    q.watch()
    await vi.advanceTimersByTimeAsync(0)
    const looks = () => q.fake.calls.filter(c => c.tool === "list_issues").length
    const before = looks()
    q.fake.add({ title: "late" })
    await vi.advanceTimersByTimeAsync(59_000)
    expect(looks()).toBe(before)
    expect(q.fired).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(q.keys()).toEqual(["TST-1"])
  })

  it("with room for more runs, picks a ticket that arrives while one runs after intervalSec", async () => {
    const q = queue({ concurrency: "2", intervalSec: "5" })
    q.fake.add({ title: "a" })
    q.watch()
    await vi.advanceTimersByTimeAsync(0)
    q.fake.add({ title: "b" })
    await vi.advanceTimersByTimeAsync(5000)
    expect(q.keys()).toEqual(["TST-1", "TST-2"])
  })

  it("does not pick a ticket again that stays in Todo after its run, and logs it once", async () => {
    const q = queue({ intervalSec: "5" })
    q.fake.add({ title: "forgotten", priority: "high" })
    q.watch()
    await vi.advanceTimersByTimeAsync(0)
    q.fake.add({ title: "behind" })
    await q.end("TST-1")
    expect(q.keys()).toEqual(["TST-1", "TST-2"])
    await q.fake.client.call("update_issue", { issueId: 2, columnId: 103 })
    await q.end("TST-2")
    await vi.advanceTimersByTimeAsync(30_000)
    expect(q.keys()).toEqual(["TST-1", "TST-2"])
    expect(q.logs.filter(l => l.includes("TST-1"))).toEqual(["issue.queue: TST-1 is still in unstarted after its run ended; not picking it again"])
  })

  it("picks a ticket again whose Run was handed back unstarted", async () => {
    vi.useFakeTimers()
    const fake = fakePlan()
    const adapter = createItsaplan({ client: async () => fake.client, onError: e => { throw e }, log: () => {} })
    fake.add({ title: "handed back" })
    const fired: string[] = []
    const ends: ((end: unknown) => void)[] = []
    const trigger = adapter.triggers["issue.queue"]!
    const stop = trigger.watch(trigger.config.parse({ project: "TST", intervalSec: 5 }), p => {
      fired.push((p as any).issue.key)
      return new Promise(resolve => ends.push(resolve))
    })
    await vi.advanceTimersByTimeAsync(0)
    ends[0]!(NOT_STARTED)
    await vi.advanceTimersByTimeAsync(0)

    expect(fired).toEqual(["TST-1", "TST-1"])
    stop()
  })

  it("keeps the tickets it took in its memory, so a replacement with a changed config does not take them again", async () => {
    const q = queue({ intervalSec: "5" })
    const memory = processMemory()
    q.fake.add({ title: "taken", priority: "high" })
    const stop = q.watch({}, memory)
    await vi.advanceTimersByTimeAsync(0)
    await q.end("TST-1")
    stop()
    expect(createItsaplan().triggers["issue.queue"]!.carryMemory).toBe(true)
    q.fake.add({ title: "new" })
    q.watch({ concurrency: "2" }, memory)
    await vi.advanceTimersByTimeAsync(0)
    expect(q.keys()).toEqual(["TST-1", "TST-2"])
  })

  it("counts the Runs its replaced trigger started toward concurrency, and looks again when they end", async () => {
    const q = queue({ intervalSec: "5", concurrency: "1" })
    const memory = processMemory()
    q.fake.add({ title: "going", priority: "high" })
    const stop = q.watch({}, memory)
    await vi.advanceTimersByTimeAsync(0)
    stop()
    q.fake.add({ title: "next" })
    q.watch({ intervalSec: "7" }, memory)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(q.keys()).toEqual(["TST-1"])

    await q.end("TST-1")
    expect(q.keys()).toEqual(["TST-1", "TST-2"])
  })

  it("works a ticket again when it comes back to Todo after leaving it", async () => {
    const q = queue({ intervalSec: "5" })
    q.fake.add({ title: "rework" })
    q.watch()
    await vi.advanceTimersByTimeAsync(0)
    await q.fake.client.call("update_issue", { issueId: 1, columnId: 102 })
    await q.end("TST-1")
    await q.fake.client.call("update_issue", { issueId: 1, columnId: 101 })
    await vi.advanceTimersByTimeAsync(5000)
    expect(q.keys()).toEqual(["TST-1", "TST-1"])
    expect(q.logs).toEqual([])
  })

  it("tries the next ticket when one is busy in another run, without marking it worked", async () => {
    const busy = new Set(["TST-1"])
    const q = queue({ intervalSec: "5" }, busy)
    q.fake.add({ title: "busy", priority: "high" })
    q.fake.add({ title: "free" })
    q.watch()
    await vi.advanceTimersByTimeAsync(0)
    expect(q.keys()).toEqual(["TST-2"])
    busy.clear()
    await q.fake.client.call("update_issue", { issueId: 2, columnId: 102 })
    await q.end("TST-2")
    expect(q.keys()).toEqual(["TST-2", "TST-1"])
  })

  it("parses concurrency, defaulting to 1", () => {
    const config = createItsaplan().triggers["issue.queue"]!.config
    expect(config.parse({ project: "TST" })).toMatchObject({ concurrency: 1, state: "unstarted" })
    expect(config.parse({ project: "TST", concurrency: "2" })).toMatchObject({ concurrency: 2 })
    expect(config.safeParse({ project: "TST", concurrency: "0" }).success).toBe(false)
  })

  it("fires nothing more once stopped", async () => {
    const q = queue({ intervalSec: "5" })
    const stop = q.watch()
    await vi.advanceTimersByTimeAsync(0)
    stop()
    q.fake.add({ title: "after stop" })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(q.fired).toEqual([])
  })
})

describe("a queue trigger's queue", () => {
  it("lists the ready tickets in queue order, then the held ones with what holds them", async () => {
    const fake = fakePlan()
    const adapter = createItsaplan({ client: async () => fake.client, env: { FL0_ITSAPLAN_TICKET_URL: "https://plan.example.com/browse/{key}" } })
    const first = fake.add({ title: "first" })
    fake.add({ title: "second" })
    const blocked = fake.add({ title: "waits" })
    fake.block(first, blocked)
    fake.add({ title: "old idea", labelIds: [201] })

    const queue = await adapter.triggers["issue.queue"]!.queue!({ project: "TST", state: "unstarted" })

    expect(queue.ready).toEqual([
      { key: "TST-1", title: "first", url: "https://plan.example.com/browse/TST-1" },
      { key: "TST-2", title: "second", url: "https://plan.example.com/browse/TST-2" },
    ])
    expect(queue.skipped).toEqual([
      { key: "TST-3", title: "waits", url: "https://plan.example.com/browse/TST-3", hold: { kind: "blocked", by: [{ key: "TST-1", url: "https://plan.example.com/browse/TST-1" }] } },
      { key: "TST-4", title: "old idea", url: "https://plan.example.com/browse/TST-4", hold: { kind: "label", label: "parked" } },
    ])
  })

  it("leaves the urls out without a ticket url, and reads a poll trigger's queue too", async () => {
    const fake = fakePlan()
    const adapter = createItsaplan({ client: async () => fake.client, env: {} })
    fake.add({ title: "first", columnId: 100 })

    expect(await adapter.triggers["queue.poll"]!.queue!({ project: "TST", state: "backlog" })).toEqual({ ready: [{ key: "TST-1", title: "first" }], skipped: [] })
  })

  it("keeps a blocked ticket's blockers between reads, so a page left open doesn't read them each time", async () => {
    const fake = fakePlan()
    const adapter = createItsaplan({ client: async () => fake.client, env: {} })
    fake.block(fake.add({ title: "first" }), fake.add({ title: "waits" }))
    const queue = adapter.triggers["issue.queue"]!.queue!
    await queue({ project: "TST" })
    await queue({ project: "TST" })

    expect(fake.calls.filter(c => c.tool === "get_issue")).toHaveLength(1)
  })
})

describe("a ticket that stacks on its blocker's open PR", () => {
  afterEach(() => vi.useRealTimers())
  type Pr = { number: number; url: string; draft: boolean; base: string }
  const pr = (fields: Partial<Pr> = {}): Pr => ({ number: 15, url: "https://github.com/acme/widgets/pull/15", draft: false, base: "main", ...fields })

  // TST-1 blocks TST-2; the blocker sits in `columnId`, and `prs` answers for its branch.
  function stack(columnId: number, prs: (head: string) => Promise<Pr[]> | Pr[], more: (fake: ReturnType<typeof fakePlan>) => void = () => {}) {
    const fake = fakePlan()
    // On the real clock, so a change since the last look is found by when it happened.
    fake.syncClock()
    const heads: string[] = []
    const openPullRequests = async (head: string) => (heads.push(head), prs(head))
    const adapter = createItsaplan({
      client: async () => fake.client, onError: e => { throw e }, log: () => {},
      env: { FL0_ITSAPLAN_TICKET_URL: "https://plan.example.com/browse/{key}" }, openPullRequests,
    })
    const blocker = fake.add({ title: "blocker", columnId })
    const blocked = fake.add({ title: "stacks", priority: "high" })
    fake.block(blocker, blocked)
    more(fake)
    return { fake, adapter, heads, queue: (config: Record<string, unknown> = {}) => adapter.triggers["issue.queue"]!.queue!({ project: "TST", state: "unstarted", ...config }) }
  }
  const heldBy = (keys: string[]) => ({ kind: "blocked", by: keys.map(key => ({ key, url: `https://plan.example.com/browse/${key}` })) })

  it("takes it as ready, with the blocker it stacks on and its PR", async () => {
    const s = stack(105, () => [pr()])
    const queue = await s.queue()

    expect(queue.ready).toEqual([{ key: "TST-2", title: "stacks", url: "https://plan.example.com/browse/TST-2", stacksOn: { key: "TST-1", url: "https://plan.example.com/browse/TST-1", pr: 15, prUrl: "https://github.com/acme/widgets/pull/15" } }])
    expect(queue.skipped).toEqual([])
    expect(s.heads).toEqual(["fl0/tst-1"])
  })

  it("stacks on a PR into whatever branch the repo merges into, as long as it isn't an fl0/ one", async () => {
    const s = stack(105, () => [pr({ base: "develop" })])
    expect((await s.queue()).ready.map(t => t.key)).toEqual(["TST-2"])
  })

  it("takes the review column the queue names, for a board that calls it something else", async () => {
    const s = stack(102, () => [pr()])
    expect((await s.queue()).ready).toEqual([])
    expect((await s.queue({ reviewColumn: "in progress" })).ready.map(t => t.key)).toEqual(["TST-2"])
  })

  it("orders a stacked ticket among the ready ones by priority then age", async () => {
    const s = stack(105, () => [pr()], fake => fake.add({ title: "low", priority: "low" }))
    expect((await s.queue()).ready.map(t => t.key)).toEqual(["TST-2", "TST-3"])
  })

  it.each([
    ["its PR is a draft", 105, () => [pr({ draft: true })]],
    ["it has no PR", 105, () => []],
    ["it has two open PRs", 105, () => [pr(), pr({ number: 16 })]],
    ["it is itself stacked", 105, () => [pr({ base: "fl0/tst-9" })]],
    ["it is In Progress, not in review", 102, () => [pr()]],
    ["its PR can't be read", 105, () => { throw new Error("gh: unavailable") }],
  ] as const)("still holds it when %s", async (_, column, prs) => {
    const s = stack(column, prs as () => Pr[])
    const queue = await s.queue()

    expect(queue.ready).toEqual([])
    expect(queue.skipped).toMatchObject([{ key: "TST-2", hold: heldBy(["TST-1"]) }])
    expect(queue.skipped[0]).not.toHaveProperty("stacksOn")
  })

  it("still holds it behind two open blockers, even when one could stack", async () => {
    const s = stack(105, () => [pr()], fake => fake.block(fake.add({ title: "other", columnId: 102 }), fake.issues[1]!))
    const queue = await s.queue()

    expect(queue.ready).toEqual([])
    expect(queue.skipped).toMatchObject([{ key: "TST-2", hold: heldBy(["TST-1", "TST-3"]) }])
    expect(s.heads).toEqual([])
  })

  it("stacks nothing without a way to read PRs, as before", async () => {
    const fake = fakePlan()
    const adapter = createItsaplan({ client: async () => fake.client, env: {} })
    fake.block(fake.add({ title: "blocker", columnId: 105 }), fake.add({ title: "waits" }))

    expect(await adapter.triggers["issue.queue"]!.queue!({ project: "TST" })).toMatchObject({ ready: [], skipped: [{ key: "TST-2", hold: { kind: "blocked" } }] })
  })

  it("holds it again once its PR goes back to draft, on the first read after its PRs were read", async () => {
    vi.useFakeTimers()
    let draft = false
    const s = stack(105, () => [pr({ draft })])
    expect((await s.queue()).ready.map(t => t.key)).toEqual(["TST-2"])
    draft = true
    vi.advanceTimersByTime(PRS_FRESH_MS)

    expect((await s.queue()).ready).toEqual([])
  })

  it("stacks it once a draft PR is ready, on the first read after its PRs were read", async () => {
    vi.useFakeTimers()
    let draft = true
    const s = stack(105, () => [pr({ draft })])
    expect((await s.queue()).ready).toEqual([])
    draft = false
    expect((await s.queue()).ready).toEqual([])
    vi.advanceTimersByTime(PRS_FRESH_MS)

    expect((await s.queue()).ready.map(t => t.key)).toEqual(["TST-2"])
  })

  it("asks GitHub for a branch's PRs once per round of reads, not once per read", async () => {
    vi.useFakeTimers()
    const s = stack(105, () => [pr()])
    await s.queue()
    await s.queue()
    await s.queue()
    expect(s.heads).toEqual(["fl0/tst-1"])
    vi.advanceTimersByTime(PRS_FRESH_MS)
    await s.queue()

    expect(s.heads).toEqual(["fl0/tst-1", "fl0/tst-1"])
  })

  it("stacks it on the very next read once the other of two blockers is done", async () => {
    const s = stack(105, () => [pr()], fake => fake.block(fake.add({ title: "other", columnId: 102 }), fake.issues[1]!))
    expect((await s.queue()).ready).toEqual([])
    await s.fake.client.call("update_issue", { issueId: 3, columnId: 103 })

    expect((await s.queue()).ready.map(t => t.key)).toEqual(["TST-2"])
  })

  it("reads a held ticket's blockers once while nothing changes, however often the queue looks", async () => {
    vi.useFakeTimers()
    const s = stack(102, () => [pr()])
    const memory = { ...processMemory(), skipped: () => {} }
    const stops = (["issue.ready", "queue.poll", "issue.queue"] as const).map(name => {
      const trigger = s.adapter.triggers[name]!
      return trigger.watch(trigger.config.parse({ project: "TST", intervalSec: 5 }), () => undefined, memory)
    })
    const reads = () => s.fake.calls.filter(c => c.tool === "get_issue").length
    // Read when first seen, and once more as the tickets made in the setup show up as changed.
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    const first = reads()
    expect(first).toBeLessThanOrEqual(2)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    for (const stop of stops) stop()

    expect(reads()).toBe(first)
    expect(s.heads).toEqual([])
  })

  it("reads no blockers for issue.ready, which never stacks", async () => {
    vi.useFakeTimers()
    const s = stack(105, () => [pr()])
    const trigger = s.adapter.triggers["issue.ready"]!
    const stop = trigger.watch(trigger.config.parse({ project: "TST", intervalSec: 5 }), () => undefined, processMemory())
    await vi.advanceTimersByTimeAsync(60_000)
    stop()

    expect(s.fake.calls.filter(c => c.tool === "get_issue")).toEqual([])
    expect(s.heads).toEqual([])
  })

  it("stacks it on the very next read once its blocker moves into review", async () => {
    const s = stack(102, () => [pr()])
    expect((await s.queue()).ready).toEqual([])
    await s.fake.client.call("update_issue", { issueId: 1, columnId: 105 })

    expect((await s.queue()).ready.map(t => t.key)).toEqual(["TST-2"])
  })

  it("is left out of ready(), nextIssue and issue.ready, which can't carry the branch it stacks on", async () => {
    vi.useFakeTimers()
    const s = stack(102, () => [pr()])
    const fired: string[] = []
    const trigger = s.adapter.triggers["issue.ready"]!
    const stop = trigger.watch(trigger.config.parse({ project: "TST", intervalSec: 5 }), p => { fired.push((p as any).issue.key); return undefined }, processMemory())
    await vi.advanceTimersByTimeAsync(0)
    await s.fake.client.call("update_issue", { issueId: 1, columnId: 105 })
    s.fake.add({ title: "plain" })
    await vi.advanceTimersByTimeAsync(5000)
    stop()
    vi.useRealTimers()

    expect((await s.queue()).ready.map(t => t.key)).toEqual(["TST-2", "TST-3"])
    expect(fired).toEqual(["TST-3"])
    const op = s.adapter.ops.nextIssue!
    expect(await op.run(op.input.parse({ project: "TST" }) as never, { key: "k", signal: new AbortController().signal })).toMatchObject({ issue: { key: "TST-3" } })
  })

  it("holds it again on the very next read once a second blocker opens", async () => {
    const s = stack(105, () => [pr()])
    expect((await s.queue()).ready.map(t => t.key)).toEqual(["TST-2"])
    s.fake.block(s.fake.add({ title: "another", columnId: 102 }), s.fake.issues[1]!)

    expect((await s.queue()).skipped).toMatchObject([{ key: "TST-2", hold: heldBy(["TST-1", "TST-3"]) }])
  })

  it.each([
    ["its PR can't be read for one look", "prs", 1],
    ["its blockers can't be read for one look", "get_issue", 1],
    ["its PR goes back to draft, then ready", "draft", 2],
  ] as const)("starts the right number of Runs on a ticket already worked when %s", async (_, fault, runs) => {
    vi.useFakeTimers()
    let on = false
    const s = stack(105, () => {
      if (on && fault === "prs") throw new Error("gh: unavailable")
      return [pr({ draft: on && fault === "draft" })]
    })
    const call = s.fake.client.call.bind(s.fake.client)
    s.fake.client.call = async (tool, args) => {
      if (on && fault === tool) throw new Error("itsaplan: unavailable")
      return call(tool, args)
    }
    const fired: string[] = []
    const trigger = s.adapter.triggers["issue.queue"]!
    const stop = trigger.watch(trigger.config.parse({ project: "TST", intervalSec: 30 }), p => { fired.push((p as any).issue.key); return Promise.resolve() }, processMemory())
    await vi.advanceTimersByTimeAsync(31_000)
    expect(fired).toEqual(["TST-2"])
    on = true
    await vi.advanceTimersByTimeAsync(30_000)
    on = false
    await vi.advanceTimersByTimeAsync(60_000)
    stop()

    expect(fired).toHaveLength(runs)
  })

  it("is fired by the poll and queue triggers with the branch and PR it stacks on", async () => {
    vi.useFakeTimers()
    const s = stack(105, () => [pr()], fake => fake.add({ title: "plain", priority: "low" }))
    const fired: Record<string, unknown[]> = {}
    const stops = (["queue.poll", "issue.queue"] as const).map(name => {
      const trigger = s.adapter.triggers[name]!
      fired[name] = []
      return trigger.watch(trigger.config.parse({ project: "TST", concurrency: 2 }), p => { fired[name]!.push(p); return undefined }, processMemory())
    })
    await vi.advanceTimersByTimeAsync(0)
    for (const stop of stops) stop()

    const stacksOn = { key: "TST-1", pr: 15, branch: "fl0/tst-1" }
    expect(fired["queue.poll"]).toMatchObject([{ issue: { key: "TST-2" }, stacksOn }])
    expect(fired["issue.queue"]).toMatchObject([{ issue: { key: "TST-2" }, stacksOn }, { issue: { key: "TST-3" } }])
    expect(fired["issue.queue"]![1]).not.toHaveProperty("stacksOn")
    vi.useRealTimers()
  })
})

describe("client", () => {
  it("unwraps the {ok, data} envelope and throws on ok: false", () => {
    expect(unwrap("t", { content: [{ type: "text", text: '{"ok":true,"status":200,"data":{"id":1}}' }] })).toEqual({ id: 1 })
    expect(() => unwrap("t", { content: [{ type: "text", text: '{"ok":false,"status":409,"error":"wip_limit_exceeded"}' }] }))
      .toThrow("itsaplan t failed (409): wip_limit_exceeded")
    expect(() => unwrap("t", { isError: true, content: [{ type: "text", text: "boom" }] })).toThrow("itsaplan t: boom")
  })

  it("reads the server from the environment first, then Claude Code's MCP config", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-itsaplan-"))
    const path = join(dir, "claude.json")
    writeFileSync(path, JSON.stringify({ mcpServers: { plan: { type: "http", url: "https://plan.test/mcp", headers: { Authorization: "Bearer x" } } } }))
    expect(await resolvePlanConfig({}, path)).toEqual({ url: "https://plan.test/mcp", headers: { Authorization: "Bearer x" } })
    expect(await resolvePlanConfig({ FL0_ITSAPLAN_URL: "https://env.test/mcp", FL0_ITSAPLAN_TOKEN: "y" }, path))
      .toEqual({ url: "https://env.test/mcp", headers: { Authorization: "Bearer y" } })
    await expect(resolvePlanConfig({}, join(dir, "missing.json"))).rejects.toThrow(/FL0_ITSAPLAN_URL/)
  })
})
