import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NOT_STARTED, processMemory, type Adapter, type TriggerMemory } from "@fl0/adapters"
import { FlowVersions, SqliteEventLog, TriggerSeen, openDb } from "@fl0/db"
import { Engine, SharedFolder, basicExecutors, type Executor, type RunEvent } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp } from "../app.ts"
import { FlowSwitch } from "../flow-switch.ts"
import { FlowFolder, formatFlow } from "../flows.ts"
import { HumanWaits } from "../waiting.ts"
import { Watcher, type StartRun } from "../watch.ts"
import { createFl0, type Fl0Adapter } from "./index.ts"
import { namesIn, redactor } from "./redact.ts"

const NOW = Date.parse("2026-12-21T12:00:00.000Z")
const DAY = 24 * 60 * 60 * 1000
const at = { x: 0, y: 0 }

const flowOf = (id: string, version: number, cmd = "true") => Flow.parse({
  id, name: id, version, policy: { budgetUsd: 5 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
    { id: "build", type: "script", label: "Build", cmd: ["sh", "-c", cmd], ...at },
    { id: "done", type: "end", label: "Done", ...at },
  ],
  edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "b-d", from: { node: "build", port: "out" }, to: { node: "done", port: "in" } }],
})

function setUp() {
  const db = openDb(":memory:")
  let clock = NOW
  const log = new SqliteEventLog(db, () => new Date(clock))
  const versions = new FlowVersions(db)
  const switches = new FlowSwitch(db)
  // A folder with no Flows; the tests that need Flow files make their own.
  const flows = new FlowFolder(join(tmpdir(), "fl0-no-flows"))
  const errors: string[] = []
  const fl0 = createFl0({
    open: () => ({ log, versions, flows, switches }), now: () => NOW, secrets: () => ["hunter2hunter2"],
    prState: async () => "merged", onError: (trigger, err) => errors.push(`${trigger}: ${(err as Error).message}`),
  })

  const start = (runId: string, flowId: string, more: Partial<Extract<RunEvent, { kind: "run.started" }>> = {}) => {
    log.append({ kind: "run.started", runId, flowId, flowVersion: 1, trigger: {}, ...more })
  }
  const finish = (runId: string, status: "succeeded" | "failed" | "stuck" | "stopped" = "succeeded", more: { reason?: string; overspentUsd?: number } = {}) => {
    log.append({ kind: "run.finished", runId, status, ...more })
  }

  return { db, log, versions, fl0, errors, start, finish, at: (ms: number) => void (clock = ms) }
}

type SetUp = ReturnType<typeof setUp>

const call = async <T = Record<string, unknown>>(fl0: Adapter, name: string, input: Record<string, unknown>, key = "doc-run:retry:0") => {
  const op = fl0.ops[name]!

  return op.output.parse(await op.run(op.input.parse(input), { key, signal: new AbortController().signal })) as T
}

describe("the fl0 adapter's ops", () => {
  let s: SetUp
  beforeEach(() => {
    s = setUp()
    s.versions.see(flowOf("widgets", 1), { source: "file", by: "sam", note: "for sam" })
    s.versions.see(flowOf("widgets", 2, "echo sam@example.com"), { source: "canvas", by: "sam" })
  })

  type Listed = { runs: { id: string; ending?: string; subject?: string; costUsd: number }[]; more: boolean }

  it("listRuns filters by Flow, status, version and period, with each Run's ending and cost", async () => {
    s.at(NOW - 10 * DAY)
    s.start("old", "widgets")
    s.finish("old")
    s.at(NOW - DAY)
    s.start("red", "widgets", { flowVersion: 2, trigger: { issue: { key: "PROJ-12", title: "Sam's login" } } })
    s.log.append({ kind: "node.failed", runId: "red", nodeId: "build", reason: "exited 1", costUsd: 2 })
    s.finish("red", "failed", { reason: "build: exited 1" })
    s.start("other", "gadgets")
    const ids = async (input: Record<string, unknown>) => (await call<Listed>(s.fl0, "listRuns", input)).runs.map(r => r.id)

    expect(await ids({})).toEqual(["other", "red", "old"])
    expect(await ids({ flow: "widgets", days: "7" })).toEqual(["red"])
    expect(await ids({ status: "succeeded, running" })).toEqual(["other", "old"])
    expect(await ids({ flow: "widgets", version: "1" })).toEqual(["old"])
    expect(await call(s.fl0, "listRuns", { flow: "widgets", limit: "1" })).toMatchObject({ runs: [{ id: "red", flow: "widgets", version: 2, status: "failed", ending: "build failed", subject: "PROJ-12", costUsd: 2 }], more: true })
    expect(s.fl0.ops.listRuns!.input.safeParse({ status: "broken" }).success).toBe(false)
  })

  it("lastOutputs gives the named Nodes' outputs from the Flow's newest finished Run before the asking one in which the first of them finished, redacted", async () => {
    type Last = { run: string | null; outputs: Record<string, unknown> }
    expect(await call<Last>(s.fl0, "lastOutputs", { flow: "widgets", nodes: "keep" }, "now:last:0")).toEqual({ run: null, outputs: {} })

    s.at(NOW - 8 * DAY)
    s.start("older", "widgets")
    s.log.append({ kind: "node.finished", runId: "older", nodeId: "keep", output: { titles: ["Old"] }, costUsd: 0 })
    s.finish("older")
    s.at(NOW - 7 * DAY)
    s.start("last", "widgets")
    s.log.append({ kind: "node.finished", runId: "last", nodeId: "keep", output: { titles: ["Cap retries"], note: "hunter2hunter2" }, costUsd: 0 })
    s.log.append({ kind: "node.finished", runId: "last", nodeId: "ask", output: { answer: [], by: "sam" }, costUsd: 0 })
    s.log.append({ kind: "node.finished", runId: "last", nodeId: "other", output: "not asked for", costUsd: 0 })
    s.finish("last")
    // A Run that failed before its first named Node finished is passed over, so what last time remembered isn't lost.
    s.at(NOW - 2 * DAY)
    s.start("broke", "widgets")
    s.log.append({ kind: "node.finished", runId: "broke", nodeId: "other", output: "got this far", costUsd: 0 })
    s.finish("broke", "failed", { reason: "diagnose: budget spent" })
    s.at(NOW - DAY)
    s.start("running", "widgets")
    s.log.append({ kind: "node.finished", runId: "running", nodeId: "keep", output: { titles: ["Unfinished"] }, costUsd: 0 })
    s.at(NOW)
    s.start("now", "widgets")

    expect(await call<Last>(s.fl0, "lastOutputs", { flow: "widgets", nodes: "keep, ask" }, "now:last:0")).toEqual({
      run: "last",
      outputs: { keep: { titles: ["Cap retries"], note: "****" }, ask: { answer: [], by: "a person" } },
    })
  })

  it("readRun gives each Node's status, cost and attempts, and the end of a failed Node's output", async () => {
    s.start("run-0001", "widgets")
    for (const kind of ["node.retrying", "node.failed"] as const) {
      s.log.append({ kind: "node.started", runId: "run-0001", nodeId: "build" })
      if (kind === "node.failed") s.log.append({ kind: "node.log", runId: "run-0001", nodeId: "build", entry: { kind: "output", text: `${"x".repeat(50)}the end` } as never })
      s.log.append({ runId: "run-0001", nodeId: "build", reason: "exited 1", cause: "script", costUsd: 1, ...(kind === "node.retrying" ? { kind, attempt: 1, delaySec: 0 } : { kind }) } as RunEvent)
    }
    s.finish("run-0001", "failed", { reason: "build: exited 1" })

    expect(await call(s.fl0, "readRun", { run: "run-0001", outputChars: "7" })).toMatchObject({
      run: { id: "run-0001", ending: "build failed", costUsd: 2 },
      nodes: [{ id: "build", type: "script", status: "failed", costUsd: 2, attempts: 2, reason: "exited ", output: "the end", truncated: true }],
    })
    await expect(call(s.fl0, "readRun", { run: "nope" })).rejects.toThrow("no Run nope")
  })

  it("gives what a Run was about as a ticket's key or a pull request's number, ready for a comment op", async () => {
    s.start("ticket", "widgets", { trigger: { issue: { key: "PROJ-12", title: "Sam's login" } } })
    s.start("pr", "widgets", { trigger: { number: 41, head: "sam/fix" } })
    s.start("nightly", "widgets", { trigger: { cron: "0 12 * * *" } })
    s.start("manual", "widgets")
    s.start("titled", "widgets", { trigger: { issue: { key: "PROJ-13" } }, title: "Sam's login" })
    s.start("titled-manual", "widgets", { title: "Sam's login" })
    const about = async (run: string) => {
      const { subject, ticket, pr } = (await call<{ run: { subject?: string; ticket?: string; pr?: number } }>(s.fl0, "readRun", { run })).run

      return { subject, ticket, pr }
    }

    expect(await about("ticket")).toEqual({ subject: "PROJ-12", ticket: "PROJ-12" })
    expect(await about("pr")).toEqual({ subject: "#41", pr: 41 })
    expect(await about("nightly")).toEqual({ subject: "cron 0 12 * * *" })
    expect(await about("manual")).toEqual({})
    expect(await about("titled")).toEqual({ subject: "PROJ-13", ticket: "PROJ-13" })
    expect(await about("titled-manual")).toEqual({})
  })

  it("readRun gives the output of a gate that didn't pass, and of no other Node that finished", async () => {
    const gated = flowOf("gated", 1)
    s.versions.see(Flow.parse({ ...gated, nodes: gated.nodes.map(n => (n.id === "build" ? { ...n, type: "gate" } : n)), edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "b-d", from: { node: "build", port: "pass" }, to: { node: "done", port: "in" } }, { id: "b-f", from: { node: "build", port: "fail" }, to: { node: "done", port: "in" } }] }), { source: "file" })
    for (const [runId, port] of [["red", "fail"], ["green", "pass"]] as const) {
      s.start(runId, "gated")
      s.log.append({ kind: "node.started", runId, nodeId: "build" })
      s.log.append({ kind: "node.finished", runId, nodeId: "build", output: { stdout: "2 tests ran" }, port, costUsd: 0 })
    }

    expect(await call(s.fl0, "readRun", { run: "red" })).toMatchObject({ nodes: [{ id: "build", status: "finished", port: "fail", output: expect.stringContaining("2 tests ran") }] })
    const { nodes } = await call<{ nodes: object[] }>(s.fl0, "readRun", { run: "green" })
    expect(nodes[0]).toMatchObject({ port: "pass" })
    expect(nodes[0]).not.toHaveProperty("output")
  })

  it("scorecard compares a Flow's versions", async () => {
    s.start("a", "widgets")
    s.log.append({ kind: "node.finished", runId: "a", nodeId: "build", output: { url: "https://github.com/acme/widgets/pull/7" }, costUsd: 1 })
    s.finish("a")
    s.start("b", "widgets", { flowVersion: 2 })
    s.finish("b", "failed")

    expect(await call(s.fl0, "scorecard", { flow: "widgets" })).toMatchObject({ rows: [
      { flowVersion: 1, runs: 1, statuses: { succeeded: 1 }, costUsd: { median: 1 }, totalCostUsd: 1, prs: { runs: 1, merged: 1 } },
      { flowVersion: 2, runs: 1, statuses: { failed: 1 }, totalCostUsd: 0 },
    ] })
  })

  it("flowVersions lists versions without who saved them, and what changed between two", async () => {
    s.start("a", "widgets")
    s.finish("a")
    const plain = await call(s.fl0, "flowVersions", { flow: "widgets" })
    expect(plain).toMatchObject({ versions: [{ version: 2, source: "canvas", runs: 0 }, { version: 1, runs: 1, succeeded: 1 }] })
    expect(plain).not.toHaveProperty("changes")

    const compared = await call<{ changes: { text: string } }>(s.fl0, "flowVersions", { flow: "widgets", from: "1" })
    expect(compared.changes).toMatchObject({ from: 1, to: 2, same: false, notesSame: true, text: expect.stringContaining("~ build") })
    expect(JSON.stringify([plain, compared])).not.toMatch(/\bsam\b/i)
    await expect(call(s.fl0, "flowVersions", { flow: "widgets", from: "9" })).rejects.toThrow("widgets has no version 9")
    expect(s.fl0.ops.flowVersions!.input.safeParse({ flow: "widgets", to: "2" }).success).toBe(false)
  })

  it("flowVersions tells a notes-only change from no change: the same graph, with the notes listed", async () => {
    const noted = { ...flowOf("widgets", 3, "echo sam@example.com"), notes: [{ id: "why", x: 0, y: 0, width: 200, height: 100, text: "Builds the widgets." }] }
    s.versions.see(noted, { source: "canvas" })
    const { changes } = await call<{ changes: { same: boolean; notesSame: boolean; text: string } }>(s.fl0, "flowVersions", { flow: "widgets", from: "2", to: "3" })

    expect(changes).toMatchObject({ same: true, notesSame: false })
    expect(changes.text).toContain("+ note why: Builds the widgets.")
  })

  describe("with Flow files", () => {
    let dir: string
    let flows: FlowFolder
    let fl0: Fl0Adapter
    let switches: FlowSwitch
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: NOW })
      dir = mkdtempSync(join(tmpdir(), "fl0-flows-"))
      for (const flow of [flowOf("widgets", 2), flowOf("gadgets", 1)]) writeFileSync(join(dir, `${flow.id}.json`), formatFlow(flow))
      writeFileSync(join(dir, "broken.json"), "{}")
      flows = new FlowFolder(dir)
      switches = new FlowSwitch(s.db, ["gadgets"])
      fl0 = createFl0({ open: () => ({ log: s.log, versions: s.versions, flows, switches: new FlowSwitch(s.db) }), now: () => NOW, secrets: () => ["hunter2hunter2"] })
      fl0.switchWith(switches)
      s.start("doc-run", "doctor")
    })
    afterEach(() => {
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true })
    })

    type Stats = { flows: { id: string; enabled: boolean; runs: number; name: string; trigger: { detail: string }; endings: unknown[]; tokens?: unknown }[] }

    it("flowStats says when fl0 paused a Flow for failing, with the Runs, so a Flow can react", async () => {
      switches.set("widgets", false, "fl0 (2 failed Runs in a row)", ["r1", "r2"])
      const [widgets] = (await call<Stats>(fl0, "flowStats", { flow: "widgets" })).flows

      expect(widgets).toMatchObject({ enabled: false, pausedBy: { by: "fl0 (2 failed Runs in a row)", runIds: ["r1", "r2"] } })
      switches.set("widgets", true, "alice")
      expect((await call<Stats>(fl0, "flowStats", { flow: "widgets" })).flows[0]).not.toHaveProperty("pausedBy")
    })

    it("flowStats matches GET /api/flows/stats for the same period", async () => {
      const usage = { input: 3, output: 2, cacheRead: 1, cacheWrite: 0 }
      for (const [id, daysAgo, version] of [["old", 40, 1], ["mid", 20, 1], ["new", 1, 2]] as const) {
        s.at(NOW - daysAgo * DAY)
        s.start(id, "widgets", { flowVersion: version })
        s.log.append({ kind: "node.started", runId: id, nodeId: "build" })
        s.log.append({ kind: "node.finished", runId: id, nodeId: "build", output: {}, costUsd: 2, usage } as never)
        s.finish(id, id === "new" ? "stopped" : "succeeded", id === "new" ? { reason: "stopped by sam" } : {})
      }
      const app = createApp({ flows, versions: s.versions, skills: () => [], switches, runs: { engine: new Engine({ log: s.log, executors: basicExecutors, workspaces: new SharedFolder(dir) }), log: s.log } })

      for (const [days, runs] of [["7", 1], ["30", 2], ["all", 3]] as const) {
        const given = await call<Stats>(fl0, "flowStats", { days })
        expect(given.flows).toEqual(await (await app.request(`/api/flows/stats?days=${days}`)).json())
        expect(given.flows.map(f => [f.id, f.runs, f.enabled])).toEqual([["gadgets", 0, false], ["widgets", runs, true]])
      }
      const [widgets] = (await call<Stats>(fl0, "flowStats", { flow: "widgets" })).flows
      expect(widgets).toMatchObject({ id: "widgets", runs: 2, tokens: { input: 6 }, endings: [{ reason: "stopped by a person", runs: 1 }] })
    })

    it("flowStats gives each reviewer agent's agreement with the person's first PR review, as the route does", async () => {
      const judged = flowOf("judged", 1)
      judged.nodes[1] = { id: "judge", type: "agent", label: "Judge", prompt: "Review it", output: {}, x: 0, y: 0 } as never
      judged.edges = judged.edges.map(e => ({ ...e, from: { ...e.from, node: e.from.node === "build" ? "judge" : e.from.node }, to: { ...e.to, node: e.to.node === "build" ? "judge" : e.to.node } }))
      writeFileSync(join(dir, "judged.json"), formatFlow(judged))
      const url = "https://github.com/acme/app/pull/7"
      s.at(NOW - 2 * DAY)
      s.start("j1", "judged")
      s.log.append({ kind: "node.finished", runId: "j1", nodeId: "judge", output: { approved: true, pr: url }, costUsd: 0.4 })
      s.finish("j1")
      s.at(NOW - DAY)
      s.start("m1", "merger", { trigger: { number: 7, url, head: "b", reviewId: "r1", state: "CHANGES_REQUESTED", author: "sam", body: "", commit: "c" } })
      s.finish("m1")
      const app = createApp({ flows, versions: s.versions, skills: () => [], switches, runs: { engine: new Engine({ log: s.log, executors: basicExecutors, workspaces: new SharedFolder(dir) }), log: s.log } })

      const given = (await call<{ flows: { id: string; reviewers?: unknown }[] }>(fl0, "flowStats", { flow: "judged" })).flows[0]!
      expect(given.reviewers).toMatchObject([{ nodeId: "judge", paired: 1, falseApproves: ["j1"], trueFailRate: 0, costPerRunUsd: 0.4 }])
      const route = (await (await app.request("/api/flows/stats?days=30")).json()) as { id: string }[]
      expect(route.find(f => f.id === "judged")).toEqual(given)
      expect(JSON.stringify(given)).not.toMatch(/\bsam\b/)
    })

    it("flowStats refuses a period it doesn't take, and a Flow that is missing or not valid", async () => {
      expect(fl0.ops.flowStats!.input.safeParse({ days: "14" }).success).toBe(false)
      await expect(call(fl0, "flowStats", { flow: "nope" })).rejects.toThrow("no Flow nope")
      await expect(call(fl0, "flowStats", { flow: "broken" })).rejects.toThrow("broken isn't valid")
    })

    it("flowStats names no person a Flow's trigger names, and no secret", async () => {
      const queue = { ...flowOf("queue", 1), name: "Sam's queue hunter2hunter2" }
      queue.nodes[0] = { ...queue.nodes[0]!, source: "adapter", adapter: "tracker", event: "issue.queue", config: { delegate: "sam", project: "PROJ" } } as never
      writeFileSync(join(dir, "queue.json"), formatFlow(queue))

      const { flows: [given] } = await call<Stats>(fl0, "flowStats", { flow: "queue" })
      expect(given!.trigger.detail).toBe("adapter tracker issue.queue (delegate=a person, project=PROJ)")
      expect(JSON.stringify(given)).not.toMatch(/\bsam\b|hunter2/i)
    })

    it("setFlowEnabled switches a Flow, recorded as done by the Flow and Run that asked", async () => {
      expect(await call(fl0, "setFlowEnabled", { flow: "widgets", enabled: "false" })).toEqual({ flow: "widgets", enabled: false, at: expect.any(String) })
      expect(switches.state("widgets")).toMatchObject({ enabled: false, by: "Flow doctor, Run doc-run" })
      expect((await call<Stats>(fl0, "flowStats", { flow: "widgets" })).flows[0]!.enabled).toBe(false)

      await call(fl0, "setFlowEnabled", { flow: "gadgets", enabled: "true" })
      expect(switches.enabled("gadgets")).toBe(true)
      await expect(call(fl0, "setFlowEnabled", { flow: "nope", enabled: "false" })).rejects.toThrow("no Flow nope")
      expect(switches.state("nope").at).toBeNull()
    })

    it("setFlowEnabled leaves a Flow already switched so as it was, without saying who did it", async () => {
      const { at } = switches.set("widgets", false, "sam")
      vi.setSystemTime(NOW + DAY)

      expect(await call(fl0, "setFlowEnabled", { flow: "widgets", enabled: "false" })).toEqual({ flow: "widgets", enabled: false, at })
      expect(switches.state("widgets").by).toBe("sam")
    })
  })

  describe("retryRun", () => {
    async function failedRun() {
      let runs = 0
      const script: Executor<"script"> = { run: async () => (runs++ ? { kind: "finished", output: {} } : { kind: "failed", reason: "red", cause: "script" }) }
      const engine = new Engine({ log: s.log, executors: { ...basicExecutors, script }, workspaces: new SharedFolder(process.cwd()) })
      const flow = flowOf("widgets", 1)
      const runId = engine.start(flow, {})
      await engine.run(runId)
      const load = async () => flow
      const waits = new HumanWaits({ engine, log: s.log, load })
      s.start("doc-run", "doctor")

      return { runId, waits, load, runs: () => runs }
    }
    const retries = (runId: string) => s.log.read(runId).filter(e => e.kind === "run.retried")

    it("retries a Run once however often the call is repeated, with the budget given", async () => {
      const { runId, waits, load, runs } = await failedRun()
      s.fl0.retryWith({ waits, load })

      // Two attempts at once, as when the first was cut off, and one after.
      const both = await Promise.all([1, 2].map(() => call(s.fl0, "retryRun", { run: runId, from: "build", budgetUsd: "9" })))
      expect(both.map(r => r.retried).sort()).toEqual([false, true])
      await vi.waitFor(() => expect(s.log.run(runId)?.status).toBe("succeeded"))
      expect(await call(s.fl0, "retryRun", { run: runId })).toEqual({ runId, from: "build", retried: false })

      expect(retries(runId)).toMatchObject([{ by: "Flow doctor", key: "doc-run:retry:0" }])
      expect(runs()).toBe(2)
      expect(s.log.spending([runId]).get(runId)?.budgetUsd).toBe(9)
    })

    it("refuses where nothing would drive the Run on, and a Run that succeeded", async () => {
      const { runId, waits, load } = await failedRun()
      await expect(call(s.fl0, "retryRun", { run: runId })).rejects.toThrow("only from fl0 watch or fl0 serve")
      expect(retries(runId)).toEqual([])

      s.fl0.retryWith({ waits, load })
      s.start("fine", "widgets")
      s.finish("fine")
      await expect(call(s.fl0, "retryRun", { run: "fine" })).rejects.toThrow("fl0: ")
    })
  })
})

describe("redaction", () => {
  it("lets no person's name or email out of any op or payload", async () => {
    const s = setUp()
    s.versions.see(flowOf("widgets", 1), { source: "file", by: "samlee" })
    s.start("run-0001", "widgets", { trigger: { number: 41, head: "samlee/fix", author: "samlee" } })
    s.log.append({ kind: "node.answered", runId: "run-0001", nodeId: "build", answer: "yes", by: "Kim Roe" } as never)
    s.log.append({ kind: "node.log", runId: "run-0001", nodeId: "build", entry: { kind: "output", text: "Author: Sam Lee <sam@example.com>\n@samlee and Kim Roe wrote to kim@example.org\nPASSWORD=hunter2hunter2 hunter2hunter2" } as never })
    s.log.append({ kind: "node.failed", runId: "run-0001", nodeId: "build", reason: "child run 1 stopped: stopped by samlee" })
    s.finish("run-0001", "stopped", { reason: "stopped by samlee" })

    const read = await call(s.fl0, "readRun", { run: "run-0001" })
    const listed = await call(s.fl0, "listRuns", {})
    expect(read).toMatchObject({ run: { ending: "stopped by a person", subject: "#41" }, nodes: [{ reason: "child run 1 stopped: stopped by a person" }] })
    expect(JSON.stringify([read, listed])).not.toMatch(/sam|kim|roe|lee|hunter2|example\./i)
  })

  it("the redact op hides the Run's names, emails and secrets in text a Flow is about to post", async () => {
    const s = setUp()
    s.start("run-0001", "widgets", { trigger: { number: 41, author: "samlee" } })
    const { text } = await call<{ text: string }>(s.fl0, "redact", { run: "run-0001", text: "@samlee broke `build`; ask kim@example.org, key hunter2hunter2" })

    expect(text).toMatch(/^a person broke `build`; ask a person, key /)
    expect(text).not.toContain("hunter2")
  })

  it("leaves what isn't a person alone", () => {
    const text = "vitest@5.1.2 failed in git@github.com:acme/widgets, see @acme/ui"
    expect(redactor(namesIn([{ by: "canvas" }, { author: "{{trigger.author}}" }, { by: "Flow doctor" }]))(text)).toBe(text)
  })

  it("stays quick on one very long line", () => {
    const began = performance.now()
    redactor(["sam"])("Aa".repeat(200_000))
    expect(performance.now() - began).toBeLessThan(2000)
  })
})

describe("the fl0 adapter's triggers", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  // Watches as a Flow would; `take` is what the watcher answers each payload with.
  function watch(fl0: Fl0Adapter, event: string, config: Record<string, unknown> = {}, { memory = processMemory(), listener = "doctor", take = () => Promise.resolve() as Promise<unknown> | undefined }: { memory?: TriggerMemory; listener?: string; take?: () => Promise<unknown> | undefined } = {}) {
    const fired: Record<string, any>[] = []
    const trigger = fl0.triggers[event]!
    const stop = trigger.watch(trigger.config.parse(config), payload => {
      fired.push(trigger.payload.parse(payload) as Record<string, any>)

      return take()
    }, memory, { flowId: listener })

    return { fired, stop, ids: () => fired.map(p => p.run.id as string) }
  }
  const look = () => vi.advanceTimersByTimeAsync(10_000)
  const begin = () => vi.advanceTimersByTimeAsync(0)

  it("run.finished fires once per ended Run, and not for what ended before it was watched", async () => {
    const s = setUp()
    s.start("before", "widgets")
    s.finish("before")
    const w = watch(s.fl0, "run.finished")
    await begin()
    s.start("a", "widgets")
    await look()
    expect(w.fired).toEqual([])

    s.finish("a", "failed", { reason: "stopped by sam" })
    await look()
    // Its worktree goes after it ends, which touches the Run again.
    s.log.append({ kind: "workspace.removed", runId: "a", path: "/tmp/a" })
    s.log.append({ kind: "workspace.removed", runId: "before", path: "/tmp/before" })
    await look()
    expect(w.fired).toMatchObject([{ run: { id: "a", flow: "widgets", status: "failed", ending: "stopped by a person" } }])

    s.log.append({ kind: "run.retried", runId: "a", from: "build", by: "sam" })
    await look()
    s.finish("a")
    await look()
    expect(w.fired.map(p => p.run.status)).toEqual(["failed", "succeeded"])
    w.stop()
    expect(s.errors).toEqual([])
  })

  it("run.finished links to where a Run went wrong: the failed Node's last attempt, on its Process, as the web app's links do", async () => {
    vi.stubEnv("FL0_URL", "")
    const s = setUp()
    const w = watch(s.fl0, "run.finished")
    await begin()
    s.start("a/1", "widgets")
    s.log.append({ kind: "node.started", runId: "a/1", nodeId: "build" })
    s.log.append({ kind: "node.retrying", runId: "a/1", nodeId: "build", attempt: 1, cause: "script", delaySec: 0, reason: "red" })
    s.log.append({ kind: "node.started", runId: "a/1", nodeId: "build" })
    s.log.append({ kind: "node.failed", runId: "a/1", nodeId: "build", reason: "red" })
    s.finish("a/1", "failed", { reason: "build failed" })
    // A gate that went red finishes, and the Run ends at a failed End: its last Node started is where it went wrong.
    s.start("b", "widgets")
    s.log.append({ kind: "node.started", runId: "b", nodeId: "plan" })
    s.log.append({ kind: "node.finished", runId: "b", nodeId: "plan", output: {}, costUsd: 0 })
    s.log.append({ kind: "node.started", runId: "b", nodeId: "checks" })
    s.log.append({ kind: "node.finished", runId: "b", nodeId: "checks", output: {}, port: "fail", costUsd: 0 })
    s.finish("b", "failed", { reason: "the checks failed" })
    s.start("c", "widgets")
    s.log.append({ kind: "node.started", runId: "c", nodeId: "build" })
    s.log.append({ kind: "node.finished", runId: "c", nodeId: "build", output: {}, costUsd: 0 })
    s.finish("c")
    await look()

    expect(w.fired.map(p => p.run.failedAt)).toEqual([
      { node: "build", attempt: 2, link: "#/runs/a%2F1?node=build&attempt=2&part=process" },
      { node: "checks", attempt: 1, link: "#/runs/b?node=checks&attempt=1&part=process" },
      undefined,
    ])
    w.stop()
    vi.unstubAllEnvs()
  })

  it("run.finished gives the whole address of where a Run went wrong when fl0's address is configured", async () => {
    vi.stubEnv("FL0_URL", "http://fl0.test:9000/")
    const s = setUp()
    const w = watch(s.fl0, "run.finished")
    await begin()
    s.start("a", "widgets")
    s.log.append({ kind: "node.started", runId: "a", nodeId: "build" })
    s.log.append({ kind: "node.failed", runId: "a", nodeId: "build", reason: "red" })
    s.finish("a", "failed", { reason: "build failed" })
    await look()
    vi.unstubAllEnvs()

    expect(w.fired[0]!.run.failedAt).toEqual({ node: "build", attempt: 1, link: "#/runs/a?node=build&attempt=1&part=process", url: "http://fl0.test:9000/#/runs/a?node=build&attempt=1&part=process" })
    w.stop()
  })

  it("run.finished honours its Flow, status and ending filters", async () => {
    const s = setUp()
    const w = watch(s.fl0, "run.finished", { flow: "widgets", status: "failed, stuck", ending: "BUDGET" })
    await begin()
    const reason = "run budget of $5 spent"
    for (const [id, flow, status, why] of [["yes", "widgets", "failed", reason], ["flow", "gadgets", "failed", reason], ["status", "widgets", "stopped", reason], ["ending", "widgets", "failed", "red"]] as const) {
      s.start(id, flow)
      s.finish(id, status, { reason: why })
    }
    await look()
    expect(w.ids()).toEqual(["yes"])
    expect(s.fl0.triggers["run.finished"]!.config.safeParse({ ending: "(" }).success).toBe(false)
    w.stop()
  })

  it("run.finished drops an ending older than maxAgeMin, as one owed while its Flow was off", async () => {
    vi.setSystemTime(NOW)
    const s = setUp()
    let on = false
    const w = watch(s.fl0, "run.finished", { maxAgeMin: "60" }, { take: () => (on ? Promise.resolve() : Promise.resolve(NOT_STARTED)) })
    await begin()
    for (const [id, minutesAgo] of [["old", 61], ["recent", 59]] as const) {
      s.at(NOW - minutesAgo * 60_000)
      s.start(id, "widgets")
      s.finish(id, "failed")
    }
    on = true
    await look()
    expect(w.ids()).toEqual(["recent"])
    w.stop()
  })

  it("never fires for a Run the listening Flow set going, at any remove", async () => {
    const s = setUp()
    const w = watch(s.fl0, "run.finished")
    await begin()
    s.start("own", "doctor")
    s.start("child", "widgets", { parent: { runId: "own", nodeId: "sub" } })
    s.start("grandchild", "widgets", { parent: { runId: "child", nodeId: "sub" } })
    // Another listener started by the end of doctor's Run: firing on it would send the two round for ever.
    s.start("answering", "nurse", { trigger: { run: { id: "own" } } })
    s.start("retried", "widgets")
    s.finish("retried", "failed")
    s.log.append({ kind: "run.retried", runId: "retried", from: "build", by: "Flow doctor", key: "own:retry:0" })
    s.start("free", "widgets")
    for (const id of ["own", "child", "grandchild", "answering", "retried", "free"]) s.finish(id, "failed")
    await look()
    expect(w.ids()).toEqual(["free"])

    s.log.append({ kind: "run.retried", runId: "retried", from: "build", by: "sam" })
    s.finish("retried", "failed")
    await look()
    expect(w.ids()).toEqual(["free", "retried"])
    w.stop()
  })

  it("offers an ending again until a Run is taken on for it, across a restart", async () => {
    const s = setUp()
    const memory = () => new TriggerSeen(s.db, "doctor/start")
    const answers: (Promise<unknown> | undefined)[] = [undefined, Promise.resolve(NOT_STARTED), Promise.resolve()]
    const first = watch(s.fl0, "run.finished", {}, { memory: memory(), take: () => answers.shift() })
    await begin()
    s.start("a", "widgets")
    s.finish("a")
    await look()
    await look()
    expect(first.ids()).toEqual(["a", "a"])
    first.stop()

    s.start("b", "widgets")
    s.finish("b")
    const second = watch(s.fl0, "run.finished", {}, { memory: memory() })
    await begin()
    await look()
    expect(second.ids()).toEqual(["a", "b"])
    second.stop()
  })

  it("run.overspent fires only for a Run past its budget", async () => {
    const s = setUp()
    const w = watch(s.fl0, "run.overspent")
    await begin()
    for (const id of ["within", "over"]) s.start(id, "widgets")
    s.finish("within")
    s.finish("over", "succeeded", { overspentUsd: 0.5 })
    await look()
    expect(w.fired).toMatchObject([{ run: { id: "over", overspentUsd: 0.5 } }])
    w.stop()
  })

  it("version.settled fires once, as a version reaches its Runs, and not for one settled before", async () => {
    const s = setUp()
    const play = (id: string, flowVersion: number, status: "succeeded" | "failed" = "succeeded", flow = "widgets") => {
      s.start(id, flow, { flowVersion })
      s.log.append({ kind: "node.finished", runId: id, nodeId: "build", output: {}, costUsd: 2 })
      s.finish(id, status)
    }
    play("a1", 1)
    play("a2", 1)
    const w = watch(s.fl0, "version.settled", { runs: "2" })
    await begin()
    play("a3", 1)
    play("b1", 2)
    for (const id of ["d1", "d2"]) play(id, 1, "succeeded", "doctor")
    await look()
    expect(w.fired).toEqual([])

    play("b2", 2, "failed")
    play("b3", 2)
    await look()
    play("b4", 2)
    await look()
    expect(w.fired).toEqual([{ flow: "widgets", version: 2, runs: 3, statuses: { succeeded: 2, failed: 1, stuck: 0, stopped: 0 }, avgCostUsd: 2 }])
    w.stop()
  })

  it("is told by the watcher which Flow is listening", async () => {
    const s = setUp()
    const doctor = Flow.parse({
      id: "doctor", name: "Doctor", version: 1, policy: { budgetUsd: 1 },
      nodes: [{ id: "start", type: "trigger", label: "Start", source: "adapter", adapter: "fl0", event: "run.finished", config: {}, ...at }], edges: [],
    })
    const started: unknown[] = []
    // Each Run ends at once, so a trigger that fired on its own Runs would go on for ever.
    const start: StartRun = (flow, trigger) => {
      const runId = `doctor-${started.push(trigger)}`
      s.start(runId, flow.id, { trigger })
      s.finish(runId)

      return { runId, done: Promise.resolve() }
    }
    const watcher = new Watcher({ flows: [doctor], adapters: { fl0: s.fl0 }, start, print: () => {} })
    await watcher.start()
    await begin()
    s.start("a", "widgets")
    s.finish("a")
    for (let i = 0; i < 3; i++) await look()
    expect(started).toMatchObject([{ run: { id: "a" } }])
    await watcher.stop()
  })
})
