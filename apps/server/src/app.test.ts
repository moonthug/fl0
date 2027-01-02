import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { FlowVersions, RunChanges, RunLeases, RunStops, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, MemoryEventLog, SharedFolder, SkillLibrary, basicExecutors, type Executor } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"
import { createApp } from "./app.ts"
import { FlowSwitch } from "./flow-switch.ts"
import { SMALL_SAMPLE, formatScorecard, scorecardOf, type PrOutcome, type ScorecardRow } from "./scorecard.ts"
import { FlowFolder, formatFlow } from "./flows.ts"
import { stopRun } from "./stop.ts"
import { processWaits } from "./waiting.ts"

// Keys out of schema order and defaults left out, as a hand-written file has them.
const handWritten = {
  name: "Demo",
  id: "demo",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { type: "trigger", id: "start", label: "Go", source: "manual", x: 0, y: 0 },
    { type: "script", id: "say", label: "Say", cmd: ["node", "-e", "0"], x: 200, y: 0 },
    { type: "end", id: "done", label: "Done", x: 400, y: 0 },
  ],
  edges: [{ to: { node: "say", port: "in" }, from: { node: "start", port: "out" }, id: "start-say" }, { to: { node: "done", port: "in" }, from: { node: "say", port: "out" }, id: "say-done" }],
}

const catalog = { github: { ops: { "pr.open": { input: z.object({ title: z.string() }) } }, triggers: {} } }

type Answer = { ok: boolean; flow: Flow; issues: { path: string; message: string }[]; version?: number }
const answer = async (res: Response) => (await res.json()) as Answer

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8" })

describe("GET /api/health", () => {
  const health = async (deps: { dir?: string; home?: string }) => {
    const app = createApp({ flows: new FlowFolder(mkdtempSync(join(tmpdir(), "fl0-flows-")), () => []), versions: new FlowVersions(openDb(":memory:")), skills: () => [], ...deps })

    return (await app.request("/api/health")).json()
  }

  it("names the folder and the home it is shown against", async () => {
    expect(await health({ dir: "/home/sam/widgets", home: "/home/sam" })).toEqual({ ok: true, dir: "/home/sam/widgets", home: "/home/sam" })
  })

  it("leaves out what it wasn't given, and home without a folder", async () => {
    expect(await health({})).toEqual({ ok: true })
    expect(await health({ home: "/home/sam" })).toEqual({ ok: true })
    expect(await health({ dir: "/srv/widgets" })).toEqual({ ok: true, dir: "/srv/widgets" })
  })
})

describe("PUT /api/flows/:id", () => {
  let dir: string
  let folder: FlowFolder
  let versions: FlowVersions
  let app: ReturnType<typeof createApp>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-flows-"))
    writeFileSync(join(dir, "demo.json"), JSON.stringify(handWritten))
    folder = new FlowFolder(dir, () => ["known-skill"], catalog)
    versions = new FlowVersions(openDb(":memory:"))
    app = createApp({ flows: folder, versions, skills: () => [] })
  })

  const load = async () => {
    const entry = await folder.get("demo")
    if (!entry?.ok) throw new Error("demo did not load")

    return entry.flow
  }
  const put = async (body: unknown, id = "demo") =>
    app.request(`/api/flows/${id}`, { method: "PUT", body: JSON.stringify(body), headers: { "content-type": "application/json" } })

  it("bumps the version, writes the file in schema order and records the version", async () => {
    const flow = await load()
    const res = await put({ ...flow, name: "Renamed" })

    expect(res.status).toBe(200)
    expect((await answer(res)).flow).toMatchObject({ name: "Renamed", version: 2 })

    const text = readFileSync(join(dir, "demo.json"), "utf8")
    expect(text).toBe(formatFlow({ ...flow, name: "Renamed", version: 2 }))
    expect(text.endsWith("}\n")).toBe(true)
    expect(Object.keys(JSON.parse(text))).toEqual(["id", "name", "version", "format", "policy", "workspace", "nodes", "edges"])
    expect(Object.keys(JSON.parse(text).edges[0])).toEqual(["id", "from", "to"])
    const [saved, parent] = versions.list("demo")
    expect([saved, parent].map(v => [v?.version, v?.flow.name, v?.source])).toEqual([[2, "Renamed", "canvas"], [1, handWritten.name, "file"]])
    expect(saved?.parentHash).toBe(parent?.hash)
  })

  it("keeps a Flow's notes through a save, after its edges, under the same graph hash as without them (ADR 0036)", async () => {
    const flow = await load()
    const notes = [{ id: "why", x: 0, y: 0, width: 320, height: 160, text: "Opens a PR.\n\nBudget kept **low** on purpose.", color: "green" }]
    expect((await put({ ...flow, notes })).status).toBe(200)

    const text = readFileSync(join(dir, "demo.json"), "utf8")
    expect(JSON.parse(text).notes).toEqual(notes)
    expect(Object.keys(JSON.parse(text)).slice(-3)).toEqual(["nodes", "edges", "notes"])
    expect((await load()).notes).toEqual(notes)
    const [saved, parent] = versions.list("demo")
    expect(saved?.flow.notes).toEqual(notes)
    expect(saved?.hash).toBe(parent?.hash)
  })

  it("refuses a stale save with 409 and leaves the file alone", async () => {
    const flow = await load()
    expect((await put(flow)).status).toBe(200)
    const before = readFileSync(join(dir, "demo.json"), "utf8")

    const res = await put({ ...flow, name: "Lost update" })

    expect(res.status).toBe(409)
    expect(await answer(res)).toMatchObject({ ok: false, version: 2 })
    expect(readFileSync(join(dir, "demo.json"), "utf8")).toBe(before)
    expect(versions.list("demo").map(v => v.version)).toEqual([2, 1])
  })

  it("lets only one of two saves of the same version through", async () => {
    const flow = await load()
    const statuses = await Promise.all([put({ ...flow, name: "A" }), put({ ...flow, name: "B" })].map(p => p.then(r => r.status)))

    expect(statuses.sort()).toEqual([200, 409])
  })

  it("refuses an invalid flow with its issues, skills and adapters included", async () => {
    const flow = await load()
    const nodes = [
      ...flow.nodes,
      { id: "think", type: "agent", label: "Think", prompt: "hi", skills: ["no-such-skill"], output: {}, x: 0, y: 0 },
      { id: "open", type: "store", label: "Open", adapter: "github", op: "pr.close", x: 0, y: 0 },
    ]

    const res = await put({ ...flow, nodes })

    expect(res.status).toBe(422)
    expect((await answer(res)).issues).toEqual([
      { path: "nodes.think.skills", message: 'unknown skill "no-such-skill"' },
      { path: "nodes.open.op", message: 'github has no op "pr.close"; it has: pr.open' },
      { path: "nodes.think", message: "think has nowhere to go; add an End" },
      { path: "nodes.open", message: "open has nowhere to go; add an End" },
    ])
    expect(JSON.parse(readFileSync(join(dir, "demo.json"), "utf8"))).toEqual(handWritten)
  })

  it("refuses a body whose id is not the flow in the URL", async () => {
    writeFileSync(join(dir, "other.json"), JSON.stringify({ ...handWritten, id: "other" }))

    const res = await put(await load(), "other")

    expect(res.status).toBe(422)
    expect((await answer(res)).issues[0]?.path).toBe("id")
  })

  it("creates a flow that has no file yet from a version-0 draft, as version 1", async () => {
    const res = await put({ ...(await load()), id: "fresh", version: 0 }, "fresh")

    expect(res.status).toBe(200)
    expect(JSON.parse(readFileSync(join(dir, "fresh.json"), "utf8"))).toMatchObject({ id: "fresh", version: 1 })
    expect(versions.list("fresh").map(v => v.version)).toEqual([1])
    expect((await put({ ...(await load()), id: "fresh", version: 0 }, "fresh")).status).toBe(409)
  })

  it("answers 404 for a flow that has no file, and for an id that is not a flow id", async () => {
    expect((await put({ ...(await load()), id: "nope" }, "nope")).status).toBe(404)
    expect((await put(await load(), "..%2Fdemo")).status).toBe(404)
  })

  it("answers 400 for a body that is not JSON", async () => {
    const res = await app.request("/api/flows/demo", { method: "PUT", body: "{", headers: { "content-type": "application/json" } })

    expect(res.status).toBe(400)
  })

  // Runs real git, which takes more than the default timeout on a busy machine.
  it("makes a save a readable git diff, and the next run runs the new version", { timeout: 60_000 }, async () => {
    git(dir, "init", "-q")
    writeFileSync(join(dir, "demo.json"), formatFlow(await load()))
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "v1")

    const flow = await load()
    await put({ ...flow, nodes: flow.nodes.map(n => (n.id === "say" ? { ...n, label: "Say it" } : n)) })

    const diff = git(dir, "diff", "-U0", "--", "demo.json").split("\n").filter(l => /^[+-] /.test(l))
    expect(diff).toEqual([
      '-  "version": 1,',
      '+  "version": 2,',
      '-      "label": "Say",',
      '+      "label": "Say it",',
    ])

    const log = new MemoryEventLog()
    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const runId = engine.start(await load(), {})

    expect(await engine.run(runId)).toMatchObject({ status: "succeeded" })
    expect(log.read(runId)[0]).toMatchObject({ kind: "run.started", flowId: "demo", flowVersion: 2 })
  })
})

describe("reading a Flow records its graph in the history (ADR 0018)", () => {
  let dir: string
  let versions: FlowVersions
  let app: ReturnType<typeof createApp>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-flows-"))
    writeFileSync(join(dir, "demo.json"), JSON.stringify(handWritten))
    writeFileSync(join(dir, "broken.json"), JSON.stringify({ id: "broken" }))
    versions = new FlowVersions(openDb(":memory:"))
    app = createApp({ flows: new FlowFolder(dir, () => [], catalog), versions, skills: () => [] })
  })

  it("keeps a hand edit that didn't change the version beside the graph read before it", async () => {
    await app.request("/api/flows/demo")
    await app.request("/api/flows/demo")
    expect(versions.list("demo")).toMatchObject([{ version: 1, source: "file" }])

    writeFileSync(join(dir, "demo.json"), JSON.stringify({ ...handWritten, nodes: handWritten.nodes.map(n => (n.id === "say" ? { ...n, cmd: ["node", "-e", "1"] } : n)) }))
    await app.request("/api/flows/demo")

    const [read, edited] = versions.list("demo")
    expect(edited).toMatchObject({ version: 1, source: "file" })
    expect(edited?.hash).not.toBe(read?.hash)
  })

  it("records every valid Flow the list reads, and nothing for one that isn't valid", async () => {
    await app.request("/api/flows")

    expect(versions.list("demo")).toMatchObject([{ version: 1, source: "file" }])
    expect(versions.list("broken")).toEqual([])
  })
})

describe("runs", () => {
  let app: ReturnType<typeof createApp>
  let dir: string
  let log: SqliteEventLog
  let engine: Engine
  let versions: FlowVersions
  const make = (runs: Partial<NonNullable<Parameters<typeof createApp>[0]["runs"]>> = {}) =>
    createApp({
      flows: new FlowFolder(dir, () => [], catalog),
      versions,
      skills: () => [],
      runs: { engine, log, pinning: () => ({ ownRepo: false, unpinned: false }), ...runs },
    })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-runs-"))
    writeFileSync(join(dir, "demo.json"), JSON.stringify(handWritten))
    writeFileSync(join(dir, "broken.json"), JSON.stringify({ id: "broken" }))
    writeFileSync(join(dir, "own.json"), JSON.stringify({ ...handWritten, id: "own", workspace: { type: "worktree", branch: "fl0/{{trigger.key}}" } }))
    log = new SqliteEventLog(openDb(join(dir, "db/fl0.db")))
    engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    versions = new FlowVersions(openDb(":memory:"))
    app = make()
  })

  const finished = (runId: string) =>
    vi.waitFor(() => expect(log.read(runId).at(-1)?.kind).toBe("run.finished"))

  it("records the Flow a run starts on in the version history, once, and shows a run the graph it started on", async () => {
    const post = () => start("demo")
    const first = ((await (await post()).json()) as { runId: string }).runId
    await post()
    expect(versions.list("demo").map(v => [v.version, v.source])).toEqual([[1, "run"]])
    expect(await (await app.request("/api/flows/demo/versions")).json()).toMatchObject({ items: [{ version: 1, runs: 2 }] })

    // The file is edited without raising its version: the history keeps both graphs, and each run names its own by hash.
    writeFileSync(join(dir, "demo.json"), JSON.stringify({ ...handWritten, name: "Edited" }))
    const edited = ((await (await post()).json()) as { runId: string }).runId

    expect(versions.list("demo").map(v => v.flow.name)).toEqual([handWritten.name, "Edited"])
    expect(versions.forRun(edited)).toBeUndefined()
    const shown = async (runId: string) => (await (await app.request(`/api/runs/${runId}/flow`)).json()) as { flow: Flow; exact: boolean }
    expect(await shown(first)).toMatchObject({ flow: { name: handWritten.name }, exact: true })
    expect(await shown(edited)).toMatchObject({ flow: { name: "Edited" }, exact: true })
  })

  it("refuses with 409 a worktree flow on the server's own repo unless fl0 is pinned (ADR 0001)", async () => {
    app = make({ pinning: () => ({ ownRepo: true, unpinned: false }) })

    const res = await start("own", { key: "FL0-1" })

    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toMatch(/pinned release/)
    expect(log.runs()).toEqual([])
  })

  describe("a Subflow", () => {
    const subflow = (more: Record<string, unknown> = {}) => ({
      id: "review", name: "Review", version: 1, kind: "subflow", policy: { budgetUsd: 1 },
      nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0, inputs: [{ key: "sha", type: "string", required: true }] },
        { id: "done", type: "end", label: "Done", x: 0, y: 0 }],
      edges: [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }],
      outputs: [{ key: "sha", type: "string", value: "{{trigger.sha}}" }],
      ...more,
    })
    const user = {
      id: "uses", name: "Uses", version: 1, policy: { budgetUsd: 1 },
      nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
        { id: "sub", type: "subflow", label: "Sub", flow: "review", input: { sha: "x" }, x: 0, y: 0 },
        { id: "done", type: "end", label: "Done", x: 0, y: 0 }],
      edges: [{ id: "s-s", from: { node: "start", port: "out" }, to: { node: "sub", port: "in" } }, { id: "s-d", from: { node: "sub", port: "out" }, to: { node: "done", port: "in" } }],
    }

    it("is listed with its kind, inputs, outputs and the Flows that use it", async () => {
      writeFileSync(join(dir, "review.json"), JSON.stringify(subflow()))
      writeFileSync(join(dir, "uses.json"), JSON.stringify(user))
      const listed = (await (await app.request("/api/flows")).json()) as Record<string, unknown>[]
      expect(listed.find(f => f.id === "demo")).toMatchObject({ kind: "flow", version: 1 })
      expect(listed.find(f => f.id === "demo")).not.toHaveProperty("usedBy")
      // A Flow without kind is listed as a Flow, and marked so a parent's subflow Node isn't told it runs the wrong kind.
      expect(listed.find(f => f.id === "uses")).toMatchObject({ kind: "flow", kindless: true })
      expect(listed.find(f => f.id === "review")).not.toHaveProperty("kindless")
      expect(listed.find(f => f.id === "review")).toMatchObject({
        kind: "subflow", inputs: [{ key: "sha", type: "string", required: true }], outputs: [{ key: "sha", type: "string" }], usedBy: ["uses"], version: subflow().version,
      })
    })

    it("is listed with the agents that resume their session, and a Flow with none without the field", async () => {
      const agent = (id: string, session: string) => ({ id, type: "agent", label: `Agent ${id}`, prompt: "Go", session, output: {}, x: 0, y: 0 })
      const nodes = [subflow().nodes[0], agent("a", "resume"), agent("b", "fresh"), agent("c", "resume"), subflow().nodes[1]]
      const edges = [["start", "a"], ["a", "b"], ["b", "c"], ["c", "done"]].map(([from, to]) => ({ id: `${from}-${to}`, from: { node: from, port: "out" }, to: { node: to, port: "in" } }))
      writeFileSync(join(dir, "review.json"), JSON.stringify(subflow({ nodes, edges })))
      const listed = (await (await app.request("/api/flows")).json()) as Record<string, unknown>[]

      expect(listed.find(f => f.id === "review")).toMatchObject({ resuming: ["Agent a", "Agent c"] })
      expect(listed.find(f => f.id === "demo")).not.toHaveProperty("resuming")
    })

    it("starts with its inputs to test it, but not when it works in its parent's workspace", async () => {
      writeFileSync(join(dir, "review.json"), JSON.stringify(subflow()))
      expect((await start("review", { trigger: { sha: "abc" } })).status).toBe(202)

      writeFileSync(join(dir, "review.json"), JSON.stringify(subflow({ workspace: { type: "inherit" } })))
      const res = await start("review", { trigger: { sha: "abc" } })
      expect(res.status).toBe(409)
      expect(((await res.json()) as { error: string }).error).toBe(`"review" works in its parent's workspace, so it only runs from a subflow Node`)
    })
  })

  it("fails a run whose engine throws, so it is never left running", async () => {
    const throwing = { start: engine.start.bind(engine), run: () => Promise.reject(new Error("boom")) } as unknown as Engine
    app = make({ engine: throwing })
    const error = vi.spyOn(console, "error").mockImplementation(() => {})

    const { runId } = (await (await start("demo")).json()) as { runId: string }

    await finished(runId)
    expect(log.read(runId).at(-1)).toMatchObject({ kind: "run.finished", status: "failed", reason: "boom" })
    expect(log.runs()[0]?.status).toBe("failed")
    error.mockRestore()
  })

  const start = (id: string, body?: unknown) =>
    app.request(`/api/flows/${id}/runs`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) })

  describe("switching a Flow on and off", () => {
    const switchTo = (id: string, body: unknown) =>
      app.request(`/api/flows/${id}/enabled`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } })
    const listed = async () => (await (await app.request("/api/flows")).json()) as { id: string; enabled: boolean }[]
    let switches: FlowSwitch

    beforeEach(() => {
      switches = new FlowSwitch(openDb(":memory:"), ["broken"])
      app = createApp({ flows: new FlowFolder(dir, () => [], catalog), versions, skills: () => [], switches, runs: { engine, log, pinning: () => ({ ownRepo: false, unpinned: false }) } })
    })

    it("has no switch for a Subflow, which no trigger starts", async () => {
      writeFileSync(join(dir, "review.json"), JSON.stringify({ ...handWritten, id: "review", kind: "subflow" }))
      const res = await switchTo("review", { enabled: false })
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: string }).error).toMatch(/Subflow/)
    })

    it("answers the switch with who switched it and when, and keeps it", async () => {
      const res = await switchTo("demo", { enabled: false })

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ enabled: false, by: expect.any(String), at: expect.any(String) })
      expect(switches.enabled("demo")).toBe(false)
    })

    it("lists each Flow with its switch, fl0.yaml's flows.off included", async () => {
      await switchTo("demo", { enabled: false })

      expect(Object.fromEntries((await listed()).map(f => [f.id, f.enabled]))).toEqual({ demo: false, broken: false, own: true })
      await switchTo("demo", { enabled: true })
      expect((await listed()).find(f => f.id === "demo")?.enabled).toBe(true)
    })

    it("gives each Flow's switch in the stats", async () => {
      await switchTo("demo", { enabled: false })
      const stats = (await (await app.request("/api/flows/stats")).json()) as { id: string; enabled: boolean }[]

      expect(Object.fromEntries(stats.map(f => [f.id, f.enabled]))).toMatchObject({ demo: false, own: true })
    })

    it("refuses a body without a boolean enabled, and a Flow it doesn't have", async () => {
      expect((await switchTo("demo", { enabled: "no" })).status).toBe(400)
      expect((await switchTo("nope", { enabled: false })).status).toBe(404)
    })

    it("still starts a Run by hand while the Flow is off, marked as started while off", async () => {
      await switchTo("demo", { enabled: false })
      const { runId } = (await (await start("demo")).json()) as { runId: string }
      await finished(runId)
      const { runId: onRun } = (await (await start("own")).json()) as { runId: string }
      await finished(onRun)

      expect(log.read(runId)[0]).toMatchObject({ kind: "run.started", startedWhileOff: true })
      expect(log.read(onRun)[0]).not.toHaveProperty("startedWhileOff")
    })
  })

  it("starts a Run from { trigger, limits } and logs the limits before it goes on", async () => {
    const res = await start("demo", { trigger: { ticket: "PROJ-1" }, limits: { budgetUsd: 20, nodes: { say: { maxAttempts: 2 } } } })

    expect(res.status).toBe(202)
    const { runId } = (await res.json()) as { runId: string }
    await finished(runId)
    const events = log.read(runId)
    expect(events[0]).toMatchObject({ kind: "run.started", trigger: { ticket: "PROJ-1" } })
    expect(events[1]).toMatchObject({ kind: "run.limits", budgetUsd: 20, nodes: { say: { maxAttempts: 2 } } })
  })

  it("refuses a body in the old shape, a bare trigger, with 400 and starts nothing", async () => {
    const res = await start("demo", { issue: { key: "PROJ-1" } })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "send { trigger, limits?, noCache? } as JSON; issue isn't one of them" })
    expect(log.runs()).toEqual([])
  })

  it.each([
    [{ budgetUsd: -1 }, "a budget of -1 isn't a positive number of dollars"],
    [{ nodes: { nope: { maxAttempts: 2 } } }, "demo v1 has no Node nope"],
    [{ nodes: { say: { maxAttempts: 0 } } }, "0 attempts for say isn't a whole number of 1 or more"],
  ])("refuses limits %j the Flow can't take, with 400 and no Run", async (limits, error) => {
    const res = await start("demo", { trigger: {}, limits })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error })
    expect(log.runs()).toEqual([])
  })

  it("refuses a bad limit with 400 and starts nothing", async () => {
    const res = await start("demo", { trigger: {}, limits: { budgetUsd: "lots" } })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "budgetUsd must be a number" })
    expect(log.runs()).toEqual([])
  })

  it("starts a canvas Run under fl0.yaml's limits for its Flow", async () => {
    app = make({ limits: { demo: { budgetUsd: 40 } } })
    const { runId } = (await (await start("demo")).json()) as { runId: string }

    expect(log.read(runId)[1]).toEqual(expect.objectContaining({ kind: "run.limits", runId, budgetUsd: 40, by: "fl0.yaml" }))
  })

  it("takes a stop request from fl0 stop for one of its runs, and stops that run alone", async () => {
    writeFileSync(join(dir, "slow.json"), JSON.stringify({ ...handWritten, id: "slow", nodes: [handWritten.nodes[0], { ...handWritten.nodes[1], cmd: ["node", "-e", "setTimeout(() => {}, 1500)"] }, handWritten.nodes[2]] }))
    const db = openDb(join(dir, "db/fl0.db"))
    const waits = processWaits("serve", db, { engine, log, load: async () => undefined, pollMs: 20 })
    app = make({ waits })
    waits.start()
    const a = ((await (await start("slow")).json()) as { runId: string }).runId
    const b = ((await (await start("slow")).json()) as { runId: string }).runId

    expect(stopRun(db, log, a, "alice")).toMatchObject({ kind: "asked", owner: expect.stringMatching(/^serve:/) })
    await finished(a)
    expect(log.read(a).at(-1)).toMatchObject({ status: "stopped", reason: "stopped by alice" })
    await vi.waitFor(() => expect(log.runs().find(r => r.id === b)?.status).toBe("succeeded"), { timeout: 5_000 })
    await waits.close()
  }, 10_000)

  describe("/api/runs/:id/limits", () => {
    let db: ReturnType<typeof openDb>
    const going = (runId: string) => (log.append({ kind: "run.started", runId, flowId: "demo", flowVersion: 1, trigger: {} }), runId)
    const limit = (runId: string, body: unknown) =>
      app.request(`/api/runs/${runId}/limits`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } })

    beforeEach(() => {
      db = openDb(join(dir, "db/fl0.db"))
      app = make({ db })
    })

    it("applies a change to a Run nobody drives, with 200 and the limits now in force", async () => {
      const runId = going("r-limit-free")

      const res = await limit(runId, { budgetUsd: 5, nodes: { say: { maxAttempts: 3 } }, by: "alice" })

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ runId, applied: true, limits: { budget: { usd: 5, flowUsd: 1, by: "alice" }, nodes: { say: { maxAttempts: 3 } } } })
      expect(log.read(runId).at(-1)).toMatchObject({ kind: "run.limits", budgetUsd: 5, nodes: { say: { maxAttempts: 3 } }, by: "alice" })
    })

    it("posts a change for the process driving a Run, with 202 and that owner", async () => {
      const runId = going("r-limit-held")
      const owner = new RunLeases(db, "watch:1:test")
      expect(owner.acquire(runId)).toBe(true)

      const res = await limit(runId, { budgetUsd: 5, by: "alice" })

      expect(res.status).toBe(202)
      expect(await res.json()).toEqual({ runId, queued: true, owner: "watch:1:test" })
      expect(new RunChanges(db).take(runId)).toEqual([{ budgetUsd: 5, by: "alice" }])
      expect(log.read(runId).some(e => e.kind === "run.limits")).toBe(false)
      owner.release(runId)
    })

    it("answers 404 for an unknown Run, 409 for a finished one, and 400 for a change it refuses", async () => {
      const runId = going("r-limit-bad")
      log.append({ kind: "node.finished", runId, nodeId: "say", output: {}, costUsd: 0.5 })

      expect((await limit("nope", { budgetUsd: 5 })).status).toBe(404)
      const below = await limit(runId, { budgetUsd: 0.25 })
      expect(below.status).toBe(400)
      expect(await below.json()).toMatchObject({ error: expect.stringContaining("below the $0.50") })
      expect((await limit(runId, { nodes: { build: { maxAttempts: 2 } } })).status).toBe(400)
      expect((await limit(runId, { budgetUsd: "lots" })).status).toBe(400)
      log.append({ kind: "run.finished", runId, status: "failed" })
      const done = await limit(runId, { budgetUsd: 5 })
      expect(done.status).toBe(409)
      expect(await done.json()).toMatchObject({ error: expect.stringContaining("fl0 retry") })
    })

    it("lists the limits in force, the Flow's, and who set them", async () => {
      const runId = going("r-limit-get")
      log.append({ kind: "run.limits", runId, budgetUsd: 3, by: "sam" })

      const res = await app.request(`/api/runs/${runId}/limits`)

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ runId, spentUsd: 0, budget: { usd: 3, flowUsd: 1, by: "sam", at: expect.any(String) } })
    })
  })

  describe("/api/runs/:id/retry", () => {
    // A Run of demo whose say failed after spending `spent`, in the shared folder.
    const failed = (runId: string, spent = 0.5) => {
      const events = [
        { kind: "run.started", flowId: "demo", flowVersion: 1, trigger: {} },
        { kind: "workspace.opened", workspace: { type: "shared", path: dir } },
        { kind: "node.started", nodeId: "start" }, { kind: "node.finished", nodeId: "start", output: {}, costUsd: 0 }, { kind: "edge.taken", edgeId: "start-say", traversal: 1 },
        { kind: "node.started", nodeId: "say" }, { kind: "node.failed", nodeId: "say", reason: "broke", cause: "script", costUsd: spent },
        { kind: "run.finished", status: "failed", reason: "say: broke" },
      ]
      for (const e of events) log.append({ ...e, runId } as never)

      return runId
    }
    const retry = (runId: string, body: unknown = {}) =>
      app.request(`/api/runs/${runId}/retry`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } })

    it("lists a failed Run under Needs you until it is dismissed, and back again once undone", async () => {
      const runId = failed("r-needs-you")
      const listed = async () => ((await (await app.request("/api/needs-you")).json()) as { runId: string; cause: string }[]).map(i => [i.runId, i.cause])
      expect(await listed()).toEqual([[runId, "other"]])

      expect((await app.request(`/api/runs/${runId}/dismiss`, { method: "POST" })).status).toBe(204)
      expect(await listed()).toEqual([])
      expect((await app.request(`/api/runs/${runId}/dismiss`, { method: "DELETE" })).status).toBe(204)
      expect(await listed()).toEqual([[runId, "other"]])
      expect((await app.request("/api/runs/nobody/dismiss", { method: "POST" })).status).toBe(404)
    })

    it("won't dismiss an ending the person didn't see: one the Run has left by ending again", async () => {
      const runId = failed("r-needs-you-stale")
      const [row] = (await (await app.request("/api/needs-you")).json()) as { runId: string; finishedAt: string }[]
      expect(row).toMatchObject({ runId, finishedAt: expect.any(String) })
      const dismiss = (finishedAt: string) => app.request(`/api/runs/${runId}/dismiss`, { method: "POST", body: JSON.stringify({ finishedAt }), headers: { "content-type": "application/json" } })

      const stale = await dismiss("2000-01-01T00:00:00.000Z")
      expect(stale.status).toBe(409)
      expect(await stale.json()).toEqual({ error: expect.stringContaining("ended again") })
      expect((await dismiss(row!.finishedAt)).status).toBe(204)
    })

    it("says a failed Run can be retried from the Node that failed, then drives it there to its end", async () => {
      const runId = failed("r-retry-ok")

      const can = await app.request(`/api/runs/${runId}/retry`)
      expect(await can.json()).toEqual({ runId, retryable: true, from: "say", kept: 1, keptBy: { start: 0, say: 1 }, cause: "other", causeText: expect.stringMatching(/: broke$/) })

      const res = await retry(runId, { by: "alice" })
      expect(res.status).toBe(202)
      expect(await res.json()).toMatchObject({ runId, from: "say", kept: 1, summary: expect.stringContaining("retrying from say") })
      await vi.waitFor(() => expect(log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
      expect(log.read(runId).filter(e => e.kind === "run.retried")).toMatchObject([{ from: "say", by: "alice" }])
    })

    it("refuses a Run stopped on its budget until it is given more, and says what it needs", async () => {
      const runId = failed("r-retry-budget", 1)

      expect(await (await app.request(`/api/runs/${runId}/retry`)).json()).toMatchObject({ retryable: false, from: "say", needs: "budget" })
      const refused = await retry(runId)
      expect(refused.status).toBe(409)
      expect(await refused.json()).toEqual({ error: "run r-retry- stopped on its budget ($1 of $1 spent); add --budget to give it more" })

      expect((await retry(runId, { budgetUsd: 2 })).status).toBe(202)
      await vi.waitFor(() => expect(log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
    })

    it("refuses a Run that succeeded or is going, a Node that never started, and one it doesn't know", async () => {
      const runId = failed("r-retry-refused")
      expect(await (await retry(runId, { from: "done" })).json()).toEqual({ error: "done never started in this Run, so it can't be retried from" })
      expect((await retry(runId, { from: 3 })).status).toBe(400)
      expect((await retry("nope")).status).toBe(404)

      log.append({ kind: "run.started", runId: "r-retry-going", flowId: "demo", flowVersion: 1, trigger: {} })
      expect((await retry("r-retry-going")).status).toBe(409)
      log.append({ kind: "run.finished", runId: "r-retry-going", status: "succeeded" })
      expect(await (await retry("r-retry-going")).json()).toEqual({ error: "run r-retry- succeeded; there is nothing to retry" })

      log.append({ kind: "run.started", runId: "r-retry-waits", flowId: "demo", flowVersion: 1, trigger: {} })
      log.append({ kind: "run.waiting", runId: "r-retry-waits", nodeIds: ["say"] })
      const waiting = await retry("r-retry-waits")
      expect(waiting.status).toBe(409)
      expect(await waiting.json()).toEqual({ error: "run r-retry- is still waiting; there is nothing to retry yet" })
      expect(await (await app.request("/api/runs/r-retry-waits/retry")).json()).toEqual({ retryable: false, reason: "run r-retry- is still waiting; there is nothing to retry yet" })
      expect(log.read("r-retry-waits").some(e => e.kind === "run.retried")).toBe(false)
    })
  })

  describe("POST /api/runs/:id/stop", () => {
    let db: ReturnType<typeof openDb>
    // A Run in the log that no process drives, as one left by a fl0 that is gone.
    const going = (runId: string) => (log.append({ kind: "run.started", runId, flowId: "demo", flowVersion: 1, trigger: {} }), runId)
    const stop = (runId: string, body?: unknown) =>
      app.request(`/api/runs/${runId}/stop`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) })

    beforeEach(() => {
      db = openDb(join(dir, "db/fl0.db"))
      app = make({ db })
    })

    it("answers 404 for an unknown Run", async () => {
      const res = await stop("nope")

      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: "not found" })
    })

    it("answers 409 with the status a finished Run ended with", async () => {
      const runId = going("r-done")
      log.append({ kind: "run.finished", runId, status: "succeeded" })

      const res = await stop(runId, { by: "alice" })

      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: "run r-done already succeeded", status: "succeeded" })
      expect(log.read(runId).filter(e => e.kind === "run.finished")).toHaveLength(1)
    })

    it("records a Run nobody drives as stopped, by the name given, with 200", async () => {
      const runId = going("r-lost")

      const res = await stop(runId, { by: "alice" })

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ runId, status: "stopped" })
      expect(log.read(runId).at(-1)).toMatchObject({ kind: "run.finished", status: "stopped", reason: "stopped by alice" })
      expect(log.runs().find(r => r.id === runId)).toMatchObject({ status: "stopped", reason: "stopped by alice" })
    })

    it("names the server's login when the canvas gives no name", async () => {
      const runId = going("r-anon")

      expect((await stop(runId)).status).toBe(200)
      expect(log.read(runId).at(-1)).toMatchObject({ reason: `stopped by ${userInfo().username}` })
    })

    it("asks the other process driving a Run to stop it, with 202 and that owner", async () => {
      const runId = going("r-held")
      const owner = new RunLeases(db, "watch:1:test")
      expect(owner.acquire(runId)).toBe(true)

      const res = await stop(runId, { by: "alice" })

      expect(res.status).toBe(202)
      expect(await res.json()).toEqual({ runId, asked: true, owner: "watch:1:test" })
      expect(new RunStops(db).take(runId)).toMatchObject({ by: "alice" })
      expect(log.read(runId).some(e => e.kind === "run.finished")).toBe(false)
      owner.release(runId)
    })

    it("stops a Run the server itself drives", async () => {
      writeFileSync(join(dir, "slow.json"), JSON.stringify({ ...handWritten, id: "slow", nodes: [handWritten.nodes[0], { ...handWritten.nodes[1], cmd: ["node", "-e", "setTimeout(() => {}, 1500)"] }, handWritten.nodes[2]] }))
      const waits = processWaits("serve", db, { engine, log, load: async () => undefined, pollMs: 20 })
      app = make({ waits, db })
      waits.start()
      const { runId } = (await (await start("slow")).json()) as { runId: string }

      const res = await stop(runId, { by: "alice" })

      expect(res.status).toBe(202)
      expect(await res.json()).toMatchObject({ asked: true, owner: expect.stringMatching(/^serve:/) })
      await finished(runId)
      expect(log.read(runId).at(-1)).toMatchObject({ status: "stopped", reason: "stopped by alice" })
      await waits.close()
    }, 10_000)

    it("answers 501 without fl0.db, and stops nothing", async () => {
      app = make()
      const runId = going("r-nodb")

      expect((await stop(runId)).status).toBe(501)
      expect(log.read(runId).some(e => e.kind === "run.finished")).toBe(false)
    })
  })

  it("refuses to start an unknown flow with 404 and an invalid one with 422", async () => {
    expect((await start("nope")).status).toBe(404)
    expect((await start("broken")).status).toBe(422)
  })

  it("starts a run that is listed and readable once it finishes", async () => {
    const res = await start("demo", { trigger: { key: "FL0-34" } })

    expect(res.status).toBe(202)
    const { runId } = (await res.json()) as { runId: string }

    await vi.waitFor(async () => {
      const { items: runs } = (await (await app.request("/api/runs")).json()) as { items: { id: string; status: string }[] }
      expect(runs).toEqual([expect.objectContaining({ id: runId, flowId: "demo", flowVersion: 1, status: "succeeded" })])
    }, { timeout: 5_000 })

    const run = (await (await app.request(`/api/runs/${runId}`)).json()) as { status: string; events: { kind: string; trigger?: unknown }[] }
    expect(run.status).toBe("succeeded")
    expect(run.events[0]).toMatchObject({ kind: "run.started", trigger: { key: "FL0-34" } })
    expect(run.events.at(-1)?.kind).toBe("run.finished")
  })

  it("takes an empty body as an empty trigger", async () => {
    const res = await start("demo")

    expect(res.status).toBe(202)
    const { runId } = (await res.json()) as { runId: string }
    await finished(runId)
    const run = (await (await app.request(`/api/runs/${runId}`)).json()) as { events: { trigger?: unknown }[] }
    expect(run.events[0]?.trigger).toEqual({})
  })

  it("serves a script node's output lines with the run's events", async () => {
    writeFileSync(join(dir, "echo.json"), JSON.stringify({ ...handWritten, id: "echo", nodes: [handWritten.nodes[0], { ...handWritten.nodes[1], cmd: ["node", "-e", "console.log('hello')"] }, handWritten.nodes[2]] }))
    const { runId } = (await (await start("echo")).json()) as { runId: string }
    await finished(runId)

    const run = (await (await app.request(`/api/runs/${runId}`)).json()) as { events: { kind: string }[] }
    expect(run.events).toContainEqual(expect.objectContaining({ kind: "node.log", nodeId: "say", entry: { kind: "output", stream: "stdout", text: "hello" } }))
  })

  it("serves an agent's transcript and a gate's stderr with the run's events", async () => {
    const talker: Executor<"agent"> = {
      async run(_node, ctx) {
        ctx.log?.({ kind: "text", text: "The word is **lantern**." })
        ctx.log?.({ kind: "tool", tool: "Bash", input: "{\"command\":\"ls\"}" })
        ctx.log?.({ kind: "tool-result", tool: "Bash", text: "no such file", error: true })

        return { kind: "finished", output: {} }
      },
    }
    engine = new Engine({ log, executors: { ...basicExecutors, agent: talker }, workspaces: new SharedFolder(dir) })
    app = make()
    writeFileSync(join(dir, "talk.json"), JSON.stringify({
      ...handWritten,
      id: "talk",
      nodes: [
        handWritten.nodes[0],
        { type: "agent", id: "think", label: "Think", prompt: "go", output: {}, x: 200, y: 0 },
        { type: "gate", id: "check", label: "Check", cmd: ["node", "-e", "console.error('nope')"], x: 400, y: 0 },
        { type: "end", id: "done", label: "Done", x: 600, y: 0 },
      ],
      edges: [{ id: "s-t", from: { node: "start", port: "out" }, to: { node: "think", port: "in" } }, { id: "t-c", from: { node: "think", port: "out" }, to: { node: "check", port: "in" } }, { id: "c-d", from: { node: "check", port: "fail" }, to: { node: "done", port: "in" } }],
    }))

    const { runId } = (await (await start("talk")).json()) as { runId: string }
    await finished(runId)

    const run = (await (await app.request(`/api/runs/${runId}`)).json()) as { events: { kind: string; nodeId?: string; entry?: unknown }[] }
    expect(run.events.filter(e => e.kind === "node.log").map(e => [e.nodeId, e.entry])).toEqual([
      ["think", { kind: "text", text: "The word is **lantern**." }],
      ["think", { kind: "tool", tool: "Bash", input: "{\"command\":\"ls\"}" }],
      ["think", { kind: "tool-result", tool: "Bash", text: "no such file", error: true }],
      ["check", { kind: "output", stream: "stderr", text: "nope" }],
    ])
  })

  it("says what a run is about, in the list and on the run", async () => {
    const { runId } = (await (await start("demo", { trigger: { issue: { key: "FL0-64", title: "Edge ids follow the node id rule" } } })).json()) as { runId: string }
    await finished(runId)

    const { items: runs } = (await (await app.request("/api/runs")).json()) as { items: { subject?: string }[] }
    const run = (await (await app.request(`/api/runs/${runId}`)).json()) as { subject?: string }
    expect(runs[0]?.subject).toBe("FL0-64 Edge ids follow the node id rule")
    expect(run.subject).toBe("FL0-64 Edge ids follow the node id rule")
  })

  it("masks a secret's bare value in the list of Runs, as on the Run", async () => {
    const secret = "acme-widgets-pw-9f8e7d"
    app = createApp({ flows: new FlowFolder(dir, () => [], catalog), versions, skills: () => [], runs: { engine, log, pinning: () => ({ ownRepo: false, unpinned: false }) }, secrets: () => [secret] })
    log.append({ kind: "run.started", runId: "r-leak", flowId: "demo", flowVersion: 1, trigger: { issue: { key: "PROJ-12", title: `pw ${secret}` } } })
    log.append({ kind: "run.finished", runId: "r-leak", status: "failed", reason: `login failed for ${secret}` })

    const text = await (await app.request("/api/runs")).text()
    expect(text).not.toContain(secret)
    const listed = (JSON.parse(text) as { items: { id: string; subject?: string; reason?: string }[] }).items.find(r => r.id === "r-leak")
    expect(listed).toMatchObject({ subject: "PROJ-12 pw ****", reason: "login failed for ****" })
  })

  describe("GET /api/runs/:id/flow", () => {
    type RunFlow = { flow: Flow; exact: boolean }
    const runFlow = (runId: string) => app.request(`/api/runs/${runId}/flow`)
    const demo = async () => {
      const entry = await new FlowFolder(dir, () => [], catalog).get("demo")
      if (!entry?.ok) throw new Error("demo did not load")

      return entry.flow
    }

    it("serves the flow at the version the run ran, however the file has changed since", async () => {
      versions.see(await demo(), { source: "canvas" })
      const { runId } = (await (await start("demo")).json()) as { runId: string }
      await finished(runId)
      writeFileSync(join(dir, "demo.json"), JSON.stringify({ ...handWritten, name: "Edited", version: 2 }))

      const res = await runFlow(runId)

      expect(res.status).toBe(200)
      expect((await res.json()) as RunFlow).toMatchObject({ exact: true, flow: { id: "demo", name: "Demo", version: 1 } })
    })

    it("serves the flow's file as it is now when the run's version was never recorded", async () => {
      // A run from before run starts recorded their Flow.
      const runId = "older"
      log.append({ kind: "run.started", runId, flowId: "demo", flowVersion: 1, trigger: {} })
      writeFileSync(join(dir, "demo.json"), JSON.stringify({ ...handWritten, name: "Edited", version: 2 }))

      const res = await runFlow(runId)

      expect(res.status).toBe(200)
      expect((await res.json()) as RunFlow).toMatchObject({ exact: false, flow: { id: "demo", name: "Edited", version: 2 } })
    })

    it("answers 404 for an unknown run, and for a run whose flow is gone or no longer valid", async () => {
      expect((await runFlow("nope")).status).toBe(404)

      log.append({ kind: "run.started", runId: "orphan", flowId: "deleted", flowVersion: 1, trigger: {} })
      log.append({ kind: "run.started", runId: "invalid", flowId: "broken", flowVersion: 1, trigger: {} })

      const res = await runFlow("orphan")
      expect(res.status).toBe(404)
      expect((await res.json()) as { error: string }).toEqual({ error: expect.stringContaining("deleted") })
      expect((await runFlow("invalid")).status).toBe(404)
    })
  })

  it("answers 404 for an unknown run", async () => {
    expect((await app.request("/api/runs/nope")).status).toBe(404)
  })
})

describe("GET /api/flows/:id/versions", () => {
  const bugFix = { ...handWritten, id: "bug-fix", name: "Bug fix" }
  let dir: string
  let app: ReturnType<typeof createApp>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-flows-"))
    writeFileSync(join(dir, "bug-fix.json"), JSON.stringify(bugFix))
    app = createApp({ flows: new FlowFolder(dir, () => [], catalog), versions: new FlowVersions(openDb(":memory:")), skills: () => [] })
  })

  const put = (body: unknown) =>
    app.request("/api/flows/bug-fix", { method: "PUT", body: JSON.stringify(body), headers: { "content-type": "application/json" } })
  const history = async (path = "") => (await app.request(`/api/flows/bug-fix/versions${path}`)).json()
  const listed = async () => ((await history()) as { items: unknown[] }).items

  it("lists each canvas save newest first, with who saved it, its note and its parent, and no graph", async () => {
    expect((await put({ ...bugFix, note: "Review loop gives up after 3 rounds" })).status).toBe(200)
    expect((await put({ ...bugFix, version: 2, name: "Bug fix v3" })).status).toBe(200)

    const [v3, v2, v1] = (await listed()) as { hash: string }[]
    expect([v3, v2, v1]).toEqual([
      { version: 3, hash: expect.stringMatching(/^[0-9a-f]{12}$/), savedAt: expect.any(String), source: "canvas", by: userInfo().username, note: null, parentId: null, parentVersion: 2, parentHash: v2!.hash, commit: null, runs: 0 },
      { version: 2, hash: expect.any(String), savedAt: expect.any(String), source: "canvas", by: userInfo().username, note: "Review loop gives up after 3 rounds", parentId: null, parentVersion: 1, parentHash: v1!.hash, commit: null, runs: 0 },
      // The file the first save was drawn from, seen as the parent.
      { version: 1, hash: expect.any(String), savedAt: expect.any(String), source: "file", by: null, note: null, parentId: null, parentVersion: null, parentHash: null, commit: null, runs: 0 },
    ])
  })

  it("keeps the note out of the Flow file", async () => {
    await put({ ...bugFix, note: "Retry twice" })

    expect(JSON.parse(readFileSync(join(dir, "bug-fix.json"), "utf8"))).not.toHaveProperty("note")
  })

  it("treats a blank note as none and refuses one that is not a string", async () => {
    expect((await put({ ...bugFix, note: 3 })).status).toBe(400)
    await put({ ...bugFix, note: "  " })

    expect(await listed()).toMatchObject([{ version: 2, note: null }, { version: 1, source: "file" }])
  })

  it("serves one version with its graph, and 404 for one the history lacks", async () => {
    await put({ ...bugFix, note: "Retry twice" })

    expect(await history("/2")).toMatchObject({ version: 2, source: "canvas", note: "Retry twice", parentVersion: 1, flow: { id: "bug-fix", name: "Bug fix", version: 2 } })
    expect((await app.request("/api/flows/bug-fix/versions/9")).status).toBe(404)
    expect((await app.request("/api/flows/bug-fix/versions/x")).status).toBe(400)
  })

  it("serves the graph a hash names when one version has two, and 404 for a hash it lacks", async () => {
    const versions = new FlowVersions(openDb(":memory:"))
    app = createApp({ flows: new FlowFolder(dir, () => [], catalog), versions, skills: () => [] })
    const first = versions.see(Flow.parse(bugFix), { source: "file" })
    const second = versions.see(Flow.parse({ ...bugFix, name: "A branch's copy" }), { source: "git" })

    expect(await history(`/1?hash=${second.hash}`)).toMatchObject({ version: 1, hash: second.hash, flow: { name: "A branch's copy" } })
    expect(await history(`/1?hash=${first.hash}`)).toMatchObject({ version: 1, hash: first.hash, flow: { name: "Bug fix" } })
    expect((await app.request("/api/flows/bug-fix/versions/1?hash=000000000000")).status).toBe(404)
  })

  it("counts no Runs for a version when the server runs nothing", async () => {
    await app.request("/api/flows/bug-fix")

    expect(await listed()).toMatchObject([{ version: 1, runs: 0 }])
  })

  it("records no parent for a new Flow's first save, which is sent at version 0", async () => {
    const res = await app.request("/api/flows/fresh-fix", { method: "PUT", body: JSON.stringify({ ...bugFix, id: "fresh-fix", version: 0 }), headers: { "content-type": "application/json" } })
    expect(res.status).toBe(200)

    expect(await (await app.request("/api/flows/fresh-fix/versions")).json()).toMatchObject({ items: [{ version: 1, source: "canvas", parentVersion: null }] })
  })

  it("lists nothing for a Flow with no history", async () => {
    expect(await (await app.request("/api/flows/nope/versions")).json()).toEqual({ items: [] })
  })

  it("refuses a stale save with 409 and records nothing", async () => {
    await put({ ...bugFix, note: "First" })

    expect((await put({ ...bugFix, note: "Stale" })).status).toBe(409)
    expect(await listed()).toMatchObject([{ version: 2, note: "First" }, { version: 1, source: "file" }])
    expect(await listed()).toHaveLength(2)
  })
})

describe("GET /api/skills", () => {
  const skill = (dir: string, name: string, description: string) => {
    mkdirSync(join(dir, name), { recursive: true })
    writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n`)
  }

  it("lists the repo's and the library's skills, reading them afresh on each request", async () => {
    const root = mkdtempSync(join(tmpdir(), "fl0-skills-"))
    const libraryDir = join(root, "library")
    const repo = join(root, "repo")
    mkdirSync(join(libraryDir, ".claude-plugin"), { recursive: true })
    writeFileSync(join(libraryDir, ".claude-plugin/plugin.json"), JSON.stringify({ name: "fl0" }))
    skill(join(libraryDir, "skills"), "tdd", "Test first.")
    skill(join(libraryDir, "skills"), "done", "Library check.")
    const library = new SkillLibrary(libraryDir)
    const app = createApp({ flows: new FlowFolder(root, () => [], catalog), versions: new FlowVersions(openDb(":memory:")), skills: () => library.list(repo) })

    expect(await (await app.request("/api/skills")).json()).toEqual([
      { name: "done", source: "library", description: "Library check.", overrides: false },
      { name: "tdd", source: "library", description: "Test first.", overrides: false },
    ])

    skill(join(repo, ".claude/skills"), "done", "Repo check.")

    expect(((await (await app.request("/api/skills")).json()) as unknown[])[0]).toEqual({ name: "done", source: "repo", description: "Repo check.", overrides: true })
  })
})

describe("formatFlow", () => {
  it("is 2-space JSON with a trailing newline", () => {
    const flow = { id: "x", name: "X" } as unknown as Flow

    expect(formatFlow(flow)).toBe('{\n  "id": "x",\n  "name": "X"\n}\n')
  })
})

describe("GET /api/flows/:id/scorecard", () => {
  const pr = (n: number) => `https://github.com/acme/widgets/pull/${n}`
  let log: SqliteEventLog
  let n = 0

  // One finished Run of demo-flow, straight into the log as the engine would write it.
  const seed = (flowVersion: number, flowHash: string | undefined, status: "succeeded" | "failed" | "stopped", steps: Record<string, unknown>[]) => {
    const runId = `run-${++n}`
    log.append({ kind: "run.started", runId, flowId: "demo-flow", flowVersion, ...(flowHash && { flowHash }), trigger: {} } as never)
    for (const step of steps) log.append({ ...step, runId } as never)
    log.append({ kind: "run.finished", runId, status } as never)
  }
  const opened = (k: number, costUsd: number) => [{ kind: "node.finished", nodeId: "pr", output: { url: pr(k) }, costUsd }]
  const failedAt = (nodeId: string, costUsd: number) => [{ kind: "node.failed", nodeId, reason: "boom", costUsd }]
  const states: Record<string, PrOutcome> = { [pr(1)]: "merged", [pr(2)]: "closed", [pr(3)]: "merged" }
  const asked: string[] = []
  const prState = async (url: string) => {
    asked.push(url)
    return states[url]
  }
  const deps = () => ({
    flows: new FlowFolder(mkdtempSync(join(tmpdir(), "fl0-scorecard-")), () => [], {}),
    versions: new FlowVersions(openDb(":memory:")),
    skills: () => [],
    runs: { engine: {} as Engine, log, pinning: () => ({ ownRepo: false, unpinned: false }) },
    prState,
  })
  const make = () => createApp(deps())

  beforeEach(() => {
    log = new SqliteEventLog(openDb(":memory:"))
    asked.length = 0
    seed(1, undefined, "failed", failedAt("tests", 2))
    seed(1, undefined, "succeeded", opened(1, 3))
    seed(2, "aaaaaaaaaaaa", "succeeded", opened(2, 4))
    seed(2, "bbbbbbbbbbbb", "succeeded", opened(3, 1))
    seed(2, "bbbbbbbbbbbb", "failed", failedAt("review", 5))
    seed(2, "bbbbbbbbbbbb", "stopped", [])
  })

  it("folds versions with the same graph together when asked, with medians from their Runs together", async () => {
    const versions = new FlowVersions(openDb(":memory:"))
    const graph = (version: number, name = "Same") => versions.see(Flow.parse({ ...handWritten, id: "same-flow", name, version }), { source: "file" }).hash!
    const same = graph(1)
    graph(2)
    const other = graph(3, "Other")
    const cost = (flowVersion: number, flowHash: string | undefined, usd: number) => {
      const runId = `same-${++n}`
      log.append({ kind: "run.started", runId, flowId: "same-flow", flowVersion, ...(flowHash && { flowHash }), trigger: {} } as never)
      log.append({ kind: "node.finished", runId, nodeId: "a", output: "", costUsd: usd } as never)
      log.append({ kind: "run.finished", runId, status: "succeeded" } as never)
    }
    cost(1, same, 1); cost(1, same, 10); cost(1, same, 11); cost(2, same, 5); cost(2, same, 6); cost(3, other, 7); cost(3, undefined, 9)
    const app = createApp({ ...deps(), versions })
    const read = async (path: string) => ((await (await app.request(path)).json()) as { rows: ScorecardRow[] }).rows

    expect((await read("/api/flows/same-flow/scorecard")).map(r => [r.flowVersion, r.costUsd.median])).toEqual([[1, 10], [2, 5], [3, 7]])
    // v3's Run from before Runs named their graph counts with its named one, in one row.
    expect((await read("/api/flows/same-flow/scorecard")).map(r => [r.flowVersion, r.runs])).toEqual([[1, 3], [2, 2], [3, 2]])
    expect((await read("/api/flows/same-flow/scorecard?merged=1")).map(r => [r.flowVersion, r.versions, r.runs, r.costUsd.median])).toEqual([[1, [1, 2], 5, 6], [3, [3], 2, 7]])
  })

  it("returns one row per version and graph, the same rows fl0 scorecard prints", async () => {
    const res = await make().request("/api/flows/demo-flow/scorecard")
    const body = await res.json() as { smallSample: number; rows: ScorecardRow[] }
    const expected = await scorecardOf({ log, versions: new FlowVersions(openDb(":memory:")), flowId: "demo-flow" }, async url => states[url])

    expect(body.smallSample).toBe(SMALL_SAMPLE)
    expect(body.rows.map(r => [r.flowVersion, r.flowHash, r.runs])).toEqual([[1, undefined, 2], [2, "aaaaaaaaaaaa", 1], [2, "bbbbbbbbbbbb", 3]])
    expect(body.rows).toMatchObject(expected)
    expect(formatScorecard(body.rows).map(line => line.split(/\s{2,}/))).toEqual([
      ["version", "runs", "succeeded", "failed", "stuck", "stopped", "ended at", "cost med / p90", "time med / p90", "PRs merged", "closed", "open"],
      ["v1", "2", "1/2", "1/2", "0/2", "0/2", "tests (1)", "$2.00 / $3.00", "0s / 0s", "1/1", "0/1", "0/1"],
      ["v2·aaaaaaa", "1", "1/1", "0/1", "0/1", "0/1", "-", "$4.00 / $4.00", "0s / 0s", "0/1", "1/1", "0/1"],
      ["v2·bbbbbbb", "3", "1/3", "1/3", "0/3", "1/3", "review (1)", "$1.00 / $5.00", "0s / 0s", "1/1", "0/1", "0/1"],
    ])
  })

  it("gives the same rows as fl0 scorecard's fold when a stored graph names a Run from before Runs named their graph", async () => {
    const versions = new FlowVersions(openDb(":memory:"))
    const { hash } = versions.see(Flow.parse({ ...handWritten, id: "demo-flow", version: 3 }), { source: "file" })
    seed(3, hash!, "succeeded", opened(4, 2))
    seed(3, undefined, "failed", failedAt("tests", 6))
    const body = await (await createApp({ ...deps(), versions }).request("/api/flows/demo-flow/scorecard")).json() as { rows: ScorecardRow[] }
    const folded = await scorecardOf({ log, versions, flowId: "demo-flow" }, async url => states[url])

    expect(body.rows).toEqual(folded)
    expect(body.rows.filter(r => r.flowVersion === 3).map(r => [r.flowHash, r.runs])).toEqual([[hash, 2]])
    expect(await scorecardOf({ log, versions, flowId: "demo-flow", last: 2, merged: true }, async url => states[url])).toEqual(
      ((await (await createApp({ ...deps(), versions }).request("/api/flows/demo-flow/scorecard?last=2&merged=1")).json()) as { rows: ScorecardRow[] }).rows,
    )
  })

  it("reads each PR once however often the canvas asks", async () => {
    const app = make()
    await app.request("/api/flows/demo-flow/scorecard")
    await app.request("/api/flows/demo-flow/scorecard")

    expect(asked.sort()).toEqual([pr(1), pr(2), pr(3)])
  })

  it("keeps only the newest Runs with last, and refuses a last that isn't a positive whole number", async () => {
    const app = make()
    const body = await (await app.request("/api/flows/demo-flow/scorecard?last=3")).json() as { rows: ScorecardRow[] }

    expect(body.rows.reduce((sum, r) => sum + r.runs, 0)).toBe(3)
    expect((await app.request("/api/flows/demo-flow/scorecard?last=0")).status).toBe(400)
    expect((await app.request("/api/flows/demo-flow/scorecard?last=x")).status).toBe(400)
  })
})

describe("GET /api/flows/stats", () => {
  const statsApp = () => createApp({ flows: new FlowFolder(mkdtempSync(join(tmpdir(), "fl0-flows-")), () => []), versions: new FlowVersions(openDb(":memory:")), skills: () => [] })

  it("answers itself rather than as the Flow named stats", async () => {
    const res = await statsApp().request("/api/flows/stats?days=7")
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([])
  })

  it("refuses a days it doesn't take", async () => {
    const res = await statsApp().request("/api/flows/stats?days=14")
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toContain("7, 30 or all")
  })
})
