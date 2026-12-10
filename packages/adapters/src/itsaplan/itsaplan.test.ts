import { afterEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolvePlanConfig, unwrap } from "./client.ts"
import { fakePlan } from "./fake.test-helper.ts"
import { createItsaplan } from "./index.ts"
import { Plan } from "./plan.ts"
import { tickers } from "./triggers.ts"

function setup() {
  const fake = fakePlan()
  const adapter = createItsaplan({ client: async () => fake.client, onError: e => { throw e } })
  // Runs an op the way a store node does: string args through the op's input schema, result through its output.
  // The Adapter contract erases op types, so results are read loosely here.
  const run = async (name: string, args: Record<string, string>): Promise<any> => {
    const op = adapter.ops[name]!
    return op.output.parse(await op.run(op.input.parse(args)))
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
})

describe("moveIssue", () => {
  it("moves to the column with the stateType, resolved from get_project", async () => {
    const { fake, run } = setup()
    fake.add({ title: "work me" })
    const { issue } = await run("moveIssue", { key: "TST-1", state: "started" })
    expect(issue).toMatchObject({ state: "started", column: "Doing" })
    expect(fake.calls.find(c => c.tool === "update_issue")?.args).toEqual({ issueId: 1, columnId: 102 })
  })

  it("leaves an issue already in that state alone", async () => {
    const { fake, run } = setup()
    fake.add({ title: "busy", columnId: 102 })
    await run("moveIssue", { key: "TST-1", state: "started" })
    expect(fake.calls.some(c => c.tool === "update_issue")).toBe(false)
  })

  it("rejects a column name in place of a stateType", async () => {
    const { run } = setup()
    await expect(run("moveIssue", { key: "TST-1", state: "Doing" })).rejects.toThrow()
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
    expect(await run("comment", { key: "TST-1", body: "Started by fl0." })).toEqual({ commentId: 5000, key: "TST-1" })
    expect(fake.calls.at(-1)).toEqual({ tool: "add_comment", args: { issueId: 1, body: "Started by fl0." } })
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

describe("listIssues, createIssues", () => {
  it("lists a project's issues without archived ones, and by state when asked", async () => {
    const { fake, run } = setup()
    fake.add({ title: "backlog", columnId: 100, labelIds: [200] })
    fake.add({ title: "ready" })
    fake.add({ title: "gone", archived: true })

    expect((await run("listIssues", { project: "TST" })).issues.map((i: any) => i.title)).toEqual(["backlog", "ready"])
    expect((await run("listIssues", { project: "TST", state: "backlog" })).issues).toMatchObject([{ title: "backlog", labels: ["engine"] }])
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

  it("queue.poll offers the head of the queue every poll", async () => {
    const { fake, plan } = setup()
    const tick = tickers["queue.poll"](plan, { project: "TST", state: "unstarted" })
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
      const stop = adapter.triggers["issue.ready"]!.watch({ project: "TST", intervalSec: "5" }, p => fired.push(p))
      await vi.advanceTimersByTimeAsync(0)
      fake.add({ title: "new", description: "What is wanted, and how to tell it is done." })
      await vi.advanceTimersByTimeAsync(5000)
      expect(fired).toMatchObject([{ issue: { title: "new", state: "unstarted", description: "What is wanted, and how to tell it is done." } }])
      stop()
      fake.add({ title: "after stop" })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(fired).toHaveLength(1)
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
