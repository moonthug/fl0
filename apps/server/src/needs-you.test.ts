import { RunDismissals, SqliteEventLog, openDb } from "@fl0/db"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { needsYou } from "./needs-you.ts"

const at = { x: 0, y: 0 }
const flow = Flow.parse({
  id: "f", name: "F", version: 1, policy: { budgetUsd: 5 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
    { id: "build", type: "script", label: "Build", cmd: ["true"], ...at },
    { id: "verdict", type: "decision", label: "Verdict", mode: "switch", cases: [{ id: "changes", when: "true" }], ...at },
    { id: "draft", type: "end", label: "Still a draft", outcome: "failed", ...at },
  ],
  edges: [
    { id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } },
    { id: "b-v", from: { node: "build", port: "out" }, to: { node: "verdict", port: "in" } },
    { id: "again", from: { node: "verdict", port: "changes" }, to: { node: "build", port: "in" }, maxTraversals: 1 },
    { id: "v-d", from: { node: "verdict", port: "otherwise" }, to: { node: "draft", port: "in" } },
  ],
})

describe("needsYou", () => {
  let db: ReturnType<typeof openDb>
  let log: SqliteEventLog
  let dismissals: RunDismissals
  const load = async () => flow
  const list = () => needsYou({ log, dismissals, load })

  beforeEach(() => {
    db = openDb(":memory:")
    log = new SqliteEventLog(db)
    dismissals = new RunDismissals(db)
  })

  const start = (runId: string, extra: Record<string, unknown> = {}) => log.append({ kind: "run.started", runId, flowId: "f", flowVersion: 1, trigger: {}, ...extra } as never)
  const fail = (runId: string, reason = "build: it broke") => {
    start(runId)
    log.append({ kind: "node.started", runId, nodeId: "build" } as never)
    log.append({ kind: "node.failed", runId, nodeId: "build", reason: "it broke", cause: "script" } as never)
    log.append({ kind: "run.finished", runId, status: "failed", reason })
  }

  it("lists failed top-level Runs and Runs waiting on a person, newest first", async () => {
    fail("a")
    start("w")
    log.append({ kind: "node.started", runId: "w", nodeId: "build" } as never)
    log.append({ kind: "node.waiting", runId: "w", nodeId: "build", until: "2030-01-01T00:00:00Z", question: "Ship it?" } as never)
    log.append({ kind: "run.waiting", runId: "w", nodeIds: ["build"] })
    start("ok")
    log.append({ kind: "run.finished", runId: "ok", status: "succeeded" })

    const items = await list()
    expect(items.map(i => [i.runId, i.kind])).toEqual([["w", "waiting"], ["a", "failed"]])
    expect(items[1]).toMatchObject({ cause: "other", causeText: "Build: it broke", stoppedAt: "build", flowName: "F" })
  })

  it("shows a failed child Run through its parent, not by itself", async () => {
    fail("parent")
    start("child", { parent: { runId: "parent", nodeId: "sub", index: 0, visit: 0 } })
    log.append({ kind: "run.finished", runId: "child", status: "failed", reason: "x" })

    expect((await list()).map(i => i.runId)).toEqual(["parent"])
  })

  it("leaves out a dismissed Run until it is retried and fails again", async () => {
    fail("a")
    dismissals.dismiss("a", log.run("a")!.finishedAt!, "alex")
    expect(await list()).toEqual([])

    log.append({ kind: "run.retried", runId: "a", from: "build", by: "alex" })
    log.append({ kind: "run.finished", runId: "a", status: "failed", reason: "build: again" })
    // The ending is told apart by its time, so this one must come later than the first.
    db.$client.prepare("UPDATE runs SET finished_at = '2099-01-01T00:00:00.000Z' WHERE id = 'a'").run()
    expect((await list()).map(i => i.runId)).toEqual(["a"])
  })

  it("says a Run whose loop ran out is out of tries, and goes on from the Decision", async () => {
    start("t")
    log.append({ kind: "node.started", runId: "t", nodeId: "build" } as never)
    log.append({ kind: "node.finished", runId: "t", nodeId: "build", output: { url: "https://github.com/acme/app/pull/12" } } as never)
    log.append({ kind: "node.started", runId: "t", nodeId: "verdict" } as never)
    log.append({ kind: "edge.spent", runId: "t", edgeId: "again" })
    log.append({ kind: "edge.taken", runId: "t", edgeId: "v-d", traversal: 1 })
    log.append({ kind: "node.started", runId: "t", nodeId: "draft" } as never)
    log.append({ kind: "run.finished", runId: "t", status: "failed", reason: "Still a draft" })

    expect((await list())[0]).toMatchObject({ cause: "out-of-tries", stoppedAt: "verdict", pr: "https://github.com/acme/app/pull/12" })
  })

  it("tells a merge conflict by its reason", async () => {
    fail("m", "merge: the branch conflicts with main")

    expect((await list())[0]).toMatchObject({ cause: "merge-conflict" })
  })

  it("lists a Run stopped on its budget, as budget spent, and not one a person stopped, whose events it doesn't read", async () => {
    start("broke")
    log.append({ kind: "node.started", runId: "broke", nodeId: "build" } as never)
    log.append({ kind: "node.finished", runId: "broke", nodeId: "build", output: {}, costUsd: 6 } as never)
    log.append({ kind: "run.finished", runId: "broke", status: "stopped", reason: "run budget of $5 spent" })
    start("halted")
    log.append({ kind: "node.started", runId: "halted", nodeId: "build" } as never)
    log.append({ kind: "run.finished", runId: "halted", status: "stopped", reason: "stopped by alex" })
    const loaded: string[] = []

    const items = await needsYou({ log, dismissals, load: async (_f, _v, runId) => (loaded.push(runId), flow) })
    expect(items.map(i => [i.runId, i.cause])).toEqual([["broke", "budget"]])
    expect(loaded).not.toContain("halted")
  })

  it("reads an ended Run once, until it ends again", async () => {
    fail("a")
    const cache = new Map()
    const loaded: string[] = []
    const counting = async (_f: string, _v: number, runId: string) => (loaded.push(runId), flow)
    await needsYou({ log, dismissals, load: counting, cache })
    expect(await needsYou({ log, dismissals, load: counting, cache })).toHaveLength(1)
    expect(loaded).toEqual(["a"])

    db.$client.prepare("UPDATE runs SET finished_at = '2099-01-01T00:00:00.000Z' WHERE id = 'a'").run()
    await needsYou({ log, dismissals, load: counting, cache })
    expect(loaded).toEqual(["a", "a"])
  })

  it("takes the Run's PR from the fields that name it, not from a link quoted in a later output", async () => {
    start("q")
    log.append({ kind: "node.started", runId: "q", nodeId: "build" } as never)
    log.append({ kind: "node.finished", runId: "q", nodeId: "build", output: { url: "https://github.com/acme/app/pull/12" } } as never)
    log.append({ kind: "node.finished", runId: "q", nodeId: "build", output: { findings: ["as in https://github.com/other/lib/pull/99"] } } as never)
    log.append({ kind: "node.failed", runId: "q", nodeId: "build", reason: "it broke", cause: "script" } as never)
    log.append({ kind: "run.finished", runId: "q", status: "failed", reason: "build: it broke" })
    start("none")
    log.append({ kind: "node.started", runId: "none", nodeId: "build" } as never)
    log.append({ kind: "node.finished", runId: "none", nodeId: "build", output: { findings: ["see https://github.com/other/lib/pull/99"] } } as never)
    log.append({ kind: "node.failed", runId: "none", nodeId: "build", reason: "it broke", cause: "script" } as never)
    log.append({ kind: "run.finished", runId: "none", status: "failed", reason: "build: it broke" })

    const items = await list()
    expect(items.find(i => i.runId === "q")?.pr).toBe("https://github.com/acme/app/pull/12")
    expect(items.find(i => i.runId === "none")).not.toHaveProperty("pr")
  })
})
