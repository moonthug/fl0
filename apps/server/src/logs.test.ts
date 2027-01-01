import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SqliteEventLog, WatcherLines, openDb } from "@fl0/db"
import type { RunEvent } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import { LogFollower, buildLogs, nodeLines, nodeOutput, parseLogFilter, type LogEntry, type LogSources } from "./logs.ts"
import { Fl0Config } from "./config/config.ts"
import { maskDeep, maskSecrets } from "./mask.ts"

const NODES = [
  { id: "triage", type: "agent", label: "Triage" },
  { id: "tests", type: "script", label: "Tests pass" },
]

// Two Runs of ticket-to-pr (one failed in its script), a quiet cron Run, and two watcher lines between them.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-19T08:00:00Z") }))
afterEach(() => vi.useRealTimers())

// Each step a second after the last, so the order is certain.
const tick = () => vi.setSystemTime(Date.now() + 1000)

function sources(): LogSources & { log: SqliteEventLog } {
  const db = openDb(":memory:")
  const log = new SqliteEventLog(db)
  const lines = new WatcherLines(db)
  const add = (e: RunEvent) => { if (e.kind === "run.started") tick(); log.append(e) }

  add({ kind: "run.started", runId: "r-ok", flowId: "ticket-to-pr", flowVersion: 1, trigger: { issue: { key: "PROJ-10", title: "Add export" } } })
  add({ kind: "node.started", runId: "r-ok", nodeId: "triage" })
  add({ kind: "node.finished", runId: "r-ok", nodeId: "triage", output: {}, costUsd: 0.68, port: "out" })
  add({ kind: "run.finished", runId: "r-ok", status: "succeeded" })
  tick()
  lines.append({ at: Date.now(), level: "warn", kind: "queue-skip", flowId: "ticket-to-pr", trigger: "tracker", ticket: "PROJ-44", reason: "blocked:PROJ-48", message: "queue skipped PROJ-44: blocked by PROJ-48 (open)" })

  add({ kind: "run.started", runId: "r-bad", flowId: "ticket-to-pr", flowVersion: 1, trigger: { issue: { key: "PROJ-12", title: "Retry uploads" } } })
  add({ kind: "node.started", runId: "r-bad", nodeId: "triage" })
  add({ kind: "node.finished", runId: "r-bad", nodeId: "triage", output: {}, costUsd: 0.5, port: "out" })
  add({ kind: "node.started", runId: "r-bad", nodeId: "tests" })
  add({ kind: "node.log", runId: "r-bad", nodeId: "tests", entry: { kind: "output", stream: "stderr", text: `GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n${"x".repeat(5000)}` } })
  add({ kind: "node.failed", runId: "r-bad", nodeId: "tests", reason: "exit 1: tests failed", cause: "error" })
  add({ kind: "run.finished", runId: "r-bad", status: "failed", reason: "tests failed" })
  tick()
  lines.append({ at: Date.now(), level: "error", kind: "start-failed", flowId: "bug-fix", message: "bug-fix: could not start a run: branch held by a kept worktree" })

  add({ kind: "run.started", runId: "r-cron", flowId: "pick-next", flowVersion: 1, trigger: { cron: "*/15 * * * *" } })
  add({ kind: "run.finished", runId: "r-cron", status: "succeeded" })

  return { log, lines, flowOf: run => (run.flowId === "ticket-to-pr" ? ({ nodes: NODES, edges: [] } as unknown as Flow) : undefined), mask: text => maskSecrets(text) }
}

const runOf = (e: LogEntry | undefined) => {
  if (e?.kind !== "run") throw new Error("not a Run")
  return e
}

const ids = (entries: ReturnType<typeof buildLogs>["items"]) => entries.map(e => (e.kind === "run" ? e.run.id : e.line.kind))

describe("buildLogs", () => {
  it("lists Runs and watcher lines newest first, a quiet cron Run flagged", () => {
    const { items: entries } = buildLogs(sources(), parseLogFilter({}))

    expect(ids(entries)).toEqual(["r-cron", "start-failed", "r-bad", "queue-skip", "r-ok"])
    expect(runOf(entries[0]).run.quiet).toBe(true)
    const ok = runOf(entries[4])
    expect(ok.run).toMatchObject({ subject: "PROJ-10 Add export", costUsd: 0.68, quiet: false })
    expect(ok.nodes[0]).toMatchObject({ nodeId: "triage", label: "Triage", type: "agent", state: "finished", port: "out", costUsd: 0.68 })
  })

  it("stamps each Node line with when it started, and each Run with its newest event's seq", () => {
    const s = sources()
    const ok = runOf(buildLogs(s, parseLogFilter({ run: "r-ok" })).items[0])

    expect(ok.nodes[0]!.startedAt).toBe(s.log.read("r-ok").find(e => e.kind === "node.started")!.at)
    expect(ok.seq).toBe(s.log.read("r-ok").at(-1)!.seq)
  })

  it("shows a failed Node's reason and its output, masked and cut", () => {
    const tests = runOf(buildLogs(sources(), parseLogFilter({ run: "r-bad" })).items[0]).nodes.find(n => n.nodeId === "tests")

    expect(tests).toMatchObject({ state: "failed", reason: "exit 1: tests failed", truncated: true })
    expect(tests!.output).toContain("GITHUB_TOKEN=****")
    expect(tests!.output).not.toContain("ghp_")
    expect(tests!.output!.length).toBeLessThan(2100)
  })

  it("filters by Flow, Run, level, Node type and text, alone and together", () => {
    const s = sources()
    const by = (q: Record<string, string>) => ids(buildLogs(s, parseLogFilter(q)).items)

    expect(by({ flow: "ticket-to-pr" })).toEqual(["r-bad", "queue-skip", "r-ok"])
    expect(by({ run: "r-bad" })).toEqual(["r-bad"])
    expect(by({ level: "warn" })).toEqual(["start-failed", "r-bad", "queue-skip"])
    expect(by({ level: "fail" })).toEqual(["start-failed", "r-bad"])
    expect(by({ nodeType: "script" })).toEqual(["r-bad"])
    expect(by({ q: "proj-44" })).toEqual(["queue-skip"])
    expect(by({ q: "export" })).toEqual(["r-ok"])
    expect(by({ flow: "ticket-to-pr", level: "warn" })).toEqual(["r-bad", "queue-skip"])
    expect(by({ flow: "ticket-to-pr", nodeType: "agent", q: "retry" })).toEqual(["r-bad"])
  })

  it("keeps only the Node lines of the chosen type", () => {
    const bad = runOf(buildLogs(sources(), parseLogFilter({ run: "r-bad", nodeType: "agent" })).items[0])

    expect(bad.nodes.map(n => n.nodeId)).toEqual(["triage"])
  })

  it("pages by cursor", () => {
    const s = sources()
    const first = buildLogs(s, parseLogFilter({ limit: "2" }))
    const second = buildLogs(s, parseLogFilter({ limit: "2", cursor: first.next }))

    expect(ids(first.items)).toEqual(["r-cron", "start-failed"])
    expect(ids(second.items)).toEqual(["r-bad", "queue-skip"])
  })

  it("loses nothing when entries share the time a page ends on", () => {
    const s = sources()
    const at = Date.now() + 60_000
    for (const ticket of ["PROJ-60", "PROJ-61", "PROJ-62"]) s.lines.append({ at, level: "info", kind: "started", ticket, message: `started ${ticket}` })
    const name = (e: LogEntry) => (e.kind === "run" ? e.run.id : e.line.ticket ?? e.line.kind)
    const seen: string[] = []
    let cursor: string | undefined
    do {
      const page = buildLogs(s, parseLogFilter({ limit: "2", ...(cursor && { cursor }) }))
      seen.push(...page.items.map(name))
      cursor = page.next
    } while (cursor)

    expect(seen).toEqual(buildLogs(s, parseLogFilter({ limit: "100" })).items.map(name))
    expect(seen.slice(0, 3).sort()).toEqual(["PROJ-60", "PROJ-61", "PROJ-62"])
    expect(new Set(seen).size).toBe(seen.length)
  })

  it("stops a page that matches little after its share of Runs, with a cursor to look further", () => {
    const s = sources()
    for (let i = 0; i < 1100; i++) s.log.append({ kind: "run.started", runId: `r-quiet-${i}`, flowId: "pick-next", flowVersion: 1, trigger: {} })
    const read = vi.spyOn(s.log, "read")
    const first = buildLogs(s, parseLogFilter({ q: "r-bad" }))

    expect(first.items).toEqual([])
    expect(read.mock.calls.length).toBeLessThanOrEqual(1000)
    expect(ids(buildLogs(s, parseLogFilter({ q: "r-bad", cursor: first.next })).items)).toEqual(["r-bad"])
  })

  it("finds a watcher line older than a page's worth of others by search and by Run", () => {
    const s = sources()
    for (let i = 0; i < 600; i++) s.lines.append({ at: Date.now() + 10_000 + i, level: "info", kind: "watching", flowId: "bug-fix", message: `watching tick ${i}` })
    s.lines.append({ at: 5, level: "info", kind: "started", flowId: "ticket-to-pr", runId: "r-old", ticket: "PROJ-7", message: "ticket-to-pr: started run r-old for PROJ-7" })

    expect(ids(buildLogs(s, parseLogFilter({ q: "proj-7", limit: "3" })).items)).toEqual(["started"])
    expect(ids(buildLogs(s, parseLogFilter({ run: "r-old", limit: "3" })).items)).toEqual(["started"])
  })

  it("gives no port to an End Node, and the timeout port to an old timeout that named none", () => {
    const at = "2026-12-19T08:00:00Z"
    const lines = nodeLines([
      { kind: "node.started", runId: "r", nodeId: "done", seq: 1, at },
      { kind: "node.finished", runId: "r", nodeId: "done", output: {}, costUsd: 0, seq: 2, at },
      { kind: "node.started", runId: "r", nodeId: "wait", seq: 3, at },
      { kind: "node.timed-out", runId: "r", nodeId: "wait", reason: "no answer", seq: 4, at },
    ] as never, [{ id: "done", type: "end" }, { id: "wait", type: "human" }])

    expect(lines.find(l => l.nodeId === "done")!.port).toBeUndefined()
    expect(lines.find(l => l.nodeId === "wait")!.port).toBe("timeout")
  })

  it("shows an End that ends the Run as failed with its reason, as the engine records it", () => {
    const at = "2026-12-19T08:00:00Z"
    const [stop] = nodeLines([
      { kind: "node.started", runId: "r", nodeId: "stop", seq: 1, at },
      { kind: "node.finished", runId: "r", nodeId: "stop", output: { outcome: "failed", reason: "disk full broke" }, seq: 2, at },
    ] as never, [{ id: "stop", type: "end" }])

    expect(stop).toMatchObject({ state: "failed", reason: "disk full broke" })
    expect(stop!.port).toBeUndefined()
  })

  it("shows a revisited Node as its latest visit, keeping cost and attempts across visits", () => {
    const at = (s: number) => `2026-12-19T08:00:0${s}Z`
    const events = [
      { kind: "node.started", runId: "r", nodeId: "build", seq: 1, at: at(0) },
      { kind: "node.failed", runId: "r", nodeId: "build", reason: "tests failed", costUsd: 1, seq: 2, at: at(2) },
      { kind: "node.started", runId: "r", nodeId: "build", seq: 3, at: at(5) },
    ]
    const running = nodeLines(events as never, [{ id: "build", type: "agent" }])[0]!
    expect(running).toMatchObject({ state: "running", attempts: 2, costUsd: 1 })
    expect(running.reason).toBeUndefined()
    expect(running.durationMs).toBeUndefined()

    const done = nodeLines([...events, { kind: "node.finished", runId: "r", nodeId: "build", output: {}, port: "out", costUsd: 2, seq: 4, at: at(8) }] as never, [{ id: "build", type: "agent" }])[0]!
    expect(done).toMatchObject({ state: "finished", port: "out", attempts: 2, costUsd: 3, durationMs: 3000, startedAt: at(5) })
    expect(done.reason).toBeUndefined()
  })

  it("keeps a script's lines apart, as the executor logs one line per event", () => {
    const events = [
      { kind: "node.log", runId: "r", nodeId: "s", seq: 1, at: "2026-12-19T08:00:00Z", entry: { kind: "output", stream: "stdout", text: "1 passing" } },
      { kind: "node.log", runId: "r", nodeId: "s", seq: 2, at: "2026-12-19T08:00:00Z", entry: { kind: "output", stream: "stderr", text: "1 failing" } },
    ] as never

    expect(nodeOutput(events, "s")).toBe("1 passing\n1 failing")
  })

  it("gives a Node's whole output, masked", () => {
    const out = nodeOutput(sources().log.read("r-bad"), "tests")

    expect(out.length).toBeGreaterThan(5000)
    expect(out).not.toContain("ghp_")
  })
})

describe("reading only what a filter may show", () => {
  it("asks the store for the Run filter, and reads only that Run's events", () => {
    const s = sources()
    const runs = vi.spyOn(s.log, "runsAfter")
    const read = vi.spyOn(s.log, "read")
    buildLogs(s, parseLogFilter({ run: "r-bad", flow: "ticket-to-pr" }))

    expect(runs).toHaveBeenCalledWith(expect.objectContaining({ runId: "r-bad", flowId: "ticket-to-pr" }), expect.anything())
    expect(read.mock.calls.map(([id]) => id)).toEqual(["r-bad"])
  })

  it("doesn't read a Run whose Flow has no Node of the chosen type", () => {
    const s = sources()
    const read = vi.spyOn(s.log, "read")
    buildLogs(s, parseLogFilter({ nodeType: "script" }))

    expect(read.mock.calls.map(([id]) => id)).not.toContain("r-cron")
  })

  it("reads only the Runs that failed or hold a failed Node for failures only", () => {
    const s = sources()
    const read = vi.spyOn(s.log, "read")

    expect(ids(buildLogs(s, parseLogFilter({ level: "fail" })).items)).toEqual(["start-failed", "r-bad"])
    expect(read.mock.calls.map(([id]) => id)).toEqual(["r-bad"])
  })

  it("still shows a succeeded Run that holds a failed Node, for failures only", () => {
    const s = sources()
    tick()
    s.log.append({ kind: "run.started", runId: "r-caught", flowId: "ticket-to-pr", flowVersion: 1, trigger: {} })
    s.log.append({ kind: "node.failed", runId: "r-caught", nodeId: "tests", reason: "flaky", cause: "error" })
    s.log.append({ kind: "run.finished", runId: "r-caught", status: "succeeded" })

    expect(ids(buildLogs(s, parseLogFilter({ level: "fail" })).items)).toEqual(["r-caught", "start-failed", "r-bad"])
  })
})

describe("masking and search", () => {
  it("masks a Run's subject and a watcher line's ticket and trigger, not only messages", () => {
    const s = { ...sources(), mask: (text: string) => text.replaceAll("hunter2-long", "****") }
    tick()
    s.log.append({ kind: "run.started", runId: "r-sub", flowId: "ticket-to-pr", flowVersion: 1, trigger: { issue: { key: "PROJ-13", title: "pw hunter2-long leaked" } } })
    s.lines.append({ at: Date.now(), level: "warn", kind: "queue-skip", flowId: "ticket-to-pr", trigger: "t-hunter2-long", ticket: "hunter2-long", message: "skipped" })

    const text = JSON.stringify(buildLogs(s, parseLogFilter({})).items)
    expect(text).not.toContain("hunter2-long")
  })

  it("doesn't find a Run by a secret its subject held, since search sees only what the page shows", () => {
    const s = { ...sources(), mask: (text: string) => text.replaceAll("hunter2-long", "****") }
    tick()
    s.log.append({ kind: "run.started", runId: "r-sub", flowId: "ticket-to-pr", flowVersion: 1, trigger: { issue: { key: "PROJ-13", title: "pw hunter2-long leaked" } } })

    expect(ids(buildLogs(s, parseLogFilter({ q: "hunter2" })).items)).toEqual([])
    expect(ids(buildLogs(s, parseLogFilter({ q: "leaked" })).items)).toEqual(["r-sub"])
  })

  it("reads a fractional limit as the default and a large one as the maximum", () => {
    expect(parseLogFilter({ limit: "2.5" })).toMatchObject({ limit: 50 })
    expect(parseLogFilter({ limit: "-5" })).toMatchObject({ limit: 50 })
    expect(parseLogFilter({ limit: "100000" })).toMatchObject({ limit: 200 })
    expect(parseLogFilter({ cursor: "abc", limit: "20" })).toMatchObject({ cursor: "abc", limit: 20 })
  })

  it("finds a Run by text that only its failed Node's output holds", () => {
    expect(ids(buildLogs(sources(), parseLogFilter({ q: "github_token" })).items)).toEqual(["r-bad"])
  })
})

describe("LogFollower", () => {
  it("gives only what arrived since it started, as the filters allow: a Run's new events, whole, and new watcher lines", () => {
    const s = sources()
    const follow = new LogFollower(s, parseLogFilter({ flow: "ticket-to-pr", level: "warn" }))
    expect(follow.tick()).toEqual([])

    tick()
    s.log.append({ kind: "run.started", runId: "r-new", flowId: "ticket-to-pr", flowVersion: 1, trigger: { issue: { key: "PROJ-20", title: "New" } } })
    s.log.append({ kind: "node.started", runId: "r-new", nodeId: "triage" })
    s.log.append({ kind: "node.failed", runId: "r-new", nodeId: "triage", reason: "usage limit", cause: "error" })
    s.log.append({ kind: "run.started", runId: "r-other", flowId: "pick-next", flowVersion: 1, trigger: { cron: "* * * * *" } })
    s.log.append({ kind: "node.started", runId: "r-ok", nodeId: "late" })
    s.lines.append({ at: Date.now(), level: "warn", kind: "queue-skip", flowId: "ticket-to-pr", ticket: "PROJ-50", reason: "label:parked", message: "queue skipped PROJ-50: held by the label Parked" })
    s.lines.append({ at: Date.now(), level: "info", kind: "watching", flowId: "ticket-to-pr", message: "watching ticket-to-pr" })
    s.lines.append({ at: Date.now(), level: "error", kind: "start-failed", flowId: "bug-fix", message: "bug-fix: could not start a run" })

    const got = follow.tick()
    expect(got.map(e => (e.kind === "run" ? e.run.id : e.line.ticket)).sort()).toEqual(["PROJ-50", "r-new"])
    expect(runOf(got.find(e => e.kind === "run")).nodes[0]).toMatchObject({ nodeId: "triage", state: "failed", reason: "usage limit" })
    expect(follow.tick()).toEqual([])
  })

  it("asks the store only for the Runs that changed, not every Run, and skips the ask when none did", () => {
    const s = sources()
    for (let i = 0; i < 50; i++) s.log.append({ kind: "run.started", runId: `r-many-${i}`, flowId: "pick-next", flowVersion: 1, trigger: {} })
    const follow = new LogFollower(s, parseLogFilter({ level: "warn" }))
    const runs = vi.spyOn(s.log, "runs")
    const runsWith = vi.spyOn(s.log, "runsWith")

    expect(follow.tick()).toEqual([])
    expect(runs).not.toHaveBeenCalled()

    s.log.append({ kind: "node.failed", runId: "r-many-7", nodeId: "x", reason: "boom", cause: "error" })
    const got = follow.tick()

    expect(runs).toHaveBeenCalledTimes(1)
    expect(runs.mock.calls[0]![0]).toMatchObject({ runIds: ["r-many-7"] })
    expect(runs.mock.results[0]!.value.map((r: { id: string }) => r.id)).toEqual(["r-many-7"])
    expect(runsWith.mock.calls[0]![1]).toEqual(["r-many-7"])
    expect(got.map(e => (e.kind === "run" ? e.run.id : ""))).toEqual(["r-many-7"])
  })
})

describe("maskSecrets", () => {
  it("hides secret values and known token shapes", () => {
    expect(maskSecrets("API_KEY=abc123 ok")).toBe("API_KEY=**** ok")
    expect(maskSecrets("token sk-ant-api03-abcdefghijklmnop done")).toBe("token **** done")
    expect(maskSecrets("nothing here")).toBe("nothing here")
    // Prose that only mentions tokens or credentials is a reason worth reading, not a secret.
    expect(maskSecrets("input tokens: 182000 of 200000")).toBe("input tokens: 182000 of 200000")
    expect(maskSecrets("Bad credentials: 401")).toBe("Bad credentials: 401")
    expect(maskSecrets("GITHUB_TOKEN: abc123")).toBe("GITHUB_TOKEN: ****")
    expect(maskSecrets(JSON.stringify({ ROCKETCHAT_PASSWORD: "pw-x1" }, null, 2))).not.toContain("pw-x1")
    expect(maskSecrets("pw hunter2-long and hunter2-longer", ["hunter2-long", "hunter2-longer"])).toBe("pw **** and ****")
    expect(maskDeep({ a: ["x hunter2-long"], n: 1, b: { c: "API_KEY=abc" } }, t => maskSecrets(t, ["hunter2-long"]))).toEqual({ a: ["x ****"], n: 1, b: { c: "API_KEY=****" } })
    expect(maskDeep({ output: { password: "pw-x1", apiToken: "t-1", note: "ok" } }, t => t)).toEqual({ output: { password: "****", apiToken: "****", note: "ok" } })
  })
})

describe("GET /api/logs", () => {
  it("serves the filtered page and a Node's whole output", async () => {
    const { createApp } = await import("./app.ts")
    const { FlowFolder } = await import("./flows.ts")
    const { FlowVersions } = await import("@fl0/db")
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    log.append({ kind: "run.started", runId: "r1", flowId: "ticket-to-pr", flowVersion: 1, trigger: {} })
    log.append({ kind: "node.started", runId: "r1", nodeId: "tests" })
    log.append({ kind: "node.log", runId: "r1", nodeId: "tests", entry: { kind: "output", stream: "stdout", text: "API_KEY=abc 1 failing" } })
    log.append({ kind: "node.failed", runId: "r1", nodeId: "tests", reason: "exit 1", cause: "error" })
    new WatcherLines(db).append({ at: Date.now() + 1000, level: "info", kind: "start", message: "watching 1 Flow" })
    const app = createApp({ flows: new FlowFolder("/nonexistent", () => []), versions: new FlowVersions(db), skills: () => [], runs: { engine: {} as never, log, db } })

    const all = await (await app.request("/api/logs")).json() as { items: { kind: string }[] }
    expect(all.items.map(e => e.kind)).toEqual(["watcher", "run"])
    const failed = await (await app.request("/api/logs?level=fail&run=r1")).json() as { items: { nodes: { reason: string }[] }[] }
    expect(failed.items[0]?.nodes[0]?.reason).toBe("exit 1")
    const out = await (await app.request("/api/runs/r1/nodes/tests/output")).json()
    expect(out).toEqual({ output: "API_KEY=**** 1 failing" })
  })

  it("hides a secret's own value, as fl0 config would, wherever it appears bare", async () => {
    const { createApp } = await import("./app.ts")
    const { FlowFolder } = await import("./flows.ts")
    const { FlowVersions } = await import("@fl0/db")
    const secret = "rc-pass-Zq81x"
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    log.append({ kind: "run.started", runId: "r1", flowId: "ticket-to-pr", flowVersion: 1, trigger: {} })
    log.append({ kind: "node.started", runId: "r1", nodeId: "notify" })
    log.append({ kind: "node.log", runId: "r1", nodeId: "notify", entry: { kind: "output", stream: "stderr", text: `login failed for bot with ${secret}` } })
    log.append({ kind: "node.failed", runId: "r1", nodeId: "notify", reason: `exit 1: bad password ${secret}`, cause: "error" })
    log.append({ kind: "run.finished", runId: "r1", status: "failed", reason: `notify failed: ${secret}` })
    const env = { FL0_ROCKETCHAT_PASSWORD: secret, FL0_GITHUB_REPO: "acme/widgets" }
    const app = createApp({ flows: new FlowFolder("/nonexistent", () => []), versions: new FlowVersions(db), skills: () => [], runs: { engine: {} as never, log, db }, secrets: () => Fl0Config.none().secretValues(env) })

    const page = await (await app.request("/api/logs?run=r1")).text()
    expect(page).not.toContain(secret)
    expect(page).toContain("bad password ****")
    const out = await (await app.request("/api/runs/r1/nodes/notify/output")).json()
    expect(out).toEqual({ output: "login failed for bot with ****" })
    // The Run's own view reads its events, so they are masked there too.
    const run = await (await app.request("/api/runs/r1")).text()
    expect(run).not.toContain(secret)
    expect(JSON.parse(run).events.find((e: { kind: string }) => e.kind === "node.failed").reason).toBe("exit 1: bad password ****")
  })
})
