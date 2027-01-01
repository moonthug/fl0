import { Hono } from "hono"
import type { Adapter } from "@fl0/adapters"
import { z } from "zod"
import { createNodeWebSocket, type NodeWebSocket } from "@hono/node-ws"
import { HTTPException } from "hono/http-exception"
import { BadCursor, RunDismissals, WatcherLines, openDb, versionSummary, type Db, type FlowVersions, type RunFilter, type RunSummary, type SqliteEventLog } from "@fl0/db"
import { channelRegistry, endOf, type ChannelRegistry, type Engine, type SkillInfo, type Stamped } from "@fl0/engine"
import { SuggestRequest, isSubflow, manualInputs, type AdapterCatalog, type Flow, type FlowSuggestEvent, type OutputCatalog } from "@fl0/graph"
import { readAnswer } from "./answers.ts"
import { attemptLogPage, attemptsOf } from "./attempts.ts"
import { LogFollower, buildLogs, nodeOutput, parseLogFilter, type LogSources, type NodeInfo } from "./logs.ts"
import { channelCatalog } from "./catalog.ts"
import { Fl0Config } from "./config/config.ts"
import { maskDeep, maskSecrets } from "./mask.ts"
import { cantRunAlone, type FlowFolder } from "./flows.ts"
import { parseDays, readFlowStats, startOfPeriod } from "./flow-stats.ts"
import { osUser, saveAsNewFlow } from "./flow-restore.ts"
import { PAGE_MAX, listOf, pageAsk } from "./paging.ts"
import { currentPinning, needsRelease, type Pinning } from "./pinning.ts"
import type { AgentsLimits, FolderLimits } from "./config/config.ts"
import { slotsInUse } from "./slots.ts"
import { SMALL_SAMPLE, cachedPrState, scorecardOf, type PrOutcome } from "./scorecard.ts"
import { FlowSwitch } from "./flow-switch.ts"
import { startRun } from "./start-run.ts"
import { stopRun } from "./stop.ts"
import { limitChangeOf, limitProblemOn, limitRun, readLimits, runsWithSpend } from "./limits.ts"
import { formatRetry, readRetryable, retryAskOf, retryRun } from "./retry.ts"
import { needsYou } from "./needs-you.ts"
import { checkFlowRequest, generateFlow, type FlowSuggestFn } from "./suggest-flow.ts"
import { SuggestError, kindOf, parseSuggestion, systemPrompt, userPrompt, type SuggestFn } from "./suggest.ts"
import { HumanWaits, flowLoader } from "./waiting.ts"
import { queueOf } from "./queue.ts"
import type { VersionCheck } from "./version-check.ts"

// skills is read on each request, so a skill added to the repo shows up without a restart.
export type AppDeps = {
  flows: FlowFolder
  versions: FlowVersions
  skills: () => SkillInfo[]
  catalog?: OutputCatalog
  // The folder this fl0 works on, so a caller can tell it has reached the right one.
  dir?: string
  // The home folder of the user running fl0, so the canvas can show dir as ~/….
  home?: string
  // Where human nodes can ask; "ui" alone when left out.
  channels?: ChannelRegistry
  // The engine and the log it writes to; without them the server only edits flows.
  // pinning says where fl0 runs from, for the ADR 0001 check; tests pass their own.
  // waits times out and resumes human nodes; the server passes its own so it can resume them at startup.
  // db is fl0.db, so a stop reaches whichever process drives the Run.
  // limits is fl0.yaml's, given to each Run started here.
  runs?: { engine: Engine; log: SqliteEventLog; pinning?: () => Pinning; waits?: HumanWaits; db?: Db; limits?: FolderLimits; agents?: AgentsLimits }
  // Asks Claude for a field's value; left out, /api/suggest answers that suggestions aren't set up, so no test reaches the real API.
  suggest?: SuggestFn
  // Asks Claude for a whole Flow; left out, /api/suggest/flow answers that it isn't set up. adapters check the draft as a save would.
  suggestFlow?: { claude: FlowSuggestFn; adapters?: AdapterCatalog }
  // How often /ws/logs looks for new lines, in ms; tests make it short.
  followMs?: number
  // The values the canvas hides, as fl0 config masks them; left out, those in this process's environment.
  secrets?: () => string[]
  // What became of a PR, for the scorecard; left out, every PR reads as unknown, so no test reaches GitHub.
  prState?: (url: string) => Promise<PrOutcome | undefined>
  // Each Flow's on/off switch (ADR 0023); left out, it is kept in runs.db and no Flow starts off.
  switches?: FlowSwitch
  // The adapters a Flow's triggers use, so the Flows page can show a queue's next tickets; left out, no Flow has a queue.
  adapters?: Record<string, Adapter>
  // Which fl0 this is, and whether a newer one is out; left out, the canvas shows no version.
  version?: VersionCheck
}

// Who stopped a Run when the canvas gives no name.
const loginName = (): string => osUser() ?? "canvas"

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

// Splits a save body into its note and the Flow; false marks a note that isn't a string, and a blank one counts as none.
function takeNote(body: unknown): { note: string | undefined | false; rest: unknown } {
  if (!isRecord(body) || !("note" in body)) return { note: undefined, rest: body }
  const { note, ...rest } = body
  if (note === undefined || note === null) return { note: undefined, rest }
  if (typeof note !== "string") return { note: false, rest }

  return { note: note.trim() || undefined, rest }
}

// Splits a save body into the old version a restored draft came from and the Flow; false marks one that isn't a version.
function takeRestoredFrom(body: unknown): { restoredFrom: { version: number; hash?: string } | undefined | false; rest: unknown } {
  if (!isRecord(body) || !("restoredFrom" in body)) return { restoredFrom: undefined, rest: body }
  const { restoredFrom, ...rest } = body
  if (restoredFrom === undefined || restoredFrom === null) return { restoredFrom: undefined, rest }
  if (!isRecord(restoredFrom) || !Number.isInteger(restoredFrom.version)) return { restoredFrom: false, rest }
  const hash = typeof restoredFrom.hash === "string" ? restoredFrom.hash : undefined

  return { restoredFrom: { version: restoredFrom.version as number, ...(hash && { hash }) }, rest }
}

// Where the Logs page reads from; the Flow version each Run ran on gives its Node labels and types, kept per version.
function logSources(versions: FlowVersions, runs: NonNullable<AppDeps["runs"]>, mask: (text: string) => string): LogSources {
  const lines = new WatcherLines(runs.db ?? openDb(":memory:"))
  const nodesSeen = new Map<string, NodeInfo[]>()
  const nodesOf = (run: RunSummary): NodeInfo[] => {
    const key = `${run.flowId}@${run.flowVersion}#${run.flowHash ?? ""}`
    if (!nodesSeen.has(key)) {
      const flow = (run.flowHash && versions.get(run.flowId, run.flowVersion, run.flowHash)?.flow) || versions.forRun(run.id) || versions.get(run.flowId, run.flowVersion)?.flow
      nodesSeen.set(key, flow ? flow.nodes.map(n => ({ id: n.id, type: n.type, label: n.label })) : [])
    }

    return nodesSeen.get(key)!
  }

  return { log: runs.log, lines, nodesOf, mask }
}

// Read once, since fl0's settings don't change while it runs.
function masker(secrets: AppDeps["secrets"] = () => Fl0Config.none().secretValues(process.env)): (text: string) => string {
  const values = secrets()

  return text => maskSecrets(text, values)
}

// A Flow's own agents that resume their session; those in a Subflow it runs start afresh with each of its child Runs.
function resumingIn(flow: Flow): { resuming?: string[] } {
  const resuming = flow.nodes.flatMap(n => (n.type === "agent" && n.session === "resume" ? [n.label] : []))

  return resuming.length ? { resuming } : {}
}

// The HTTP API without a listener, so tests drive it with app.request against a temporary flows folder.
export function createApp({ flows, versions, skills, catalog = {}, channels = channelRegistry(), dir, home, runs, suggest, suggestFlow, secrets, prState = async () => undefined, switches = new FlowSwitch(runs?.db), adapters = {}, version }: AppDeps): Hono {
  const app = new Hono()
  const readPr = cachedPrState(prState)

  // A cursor from another list, or made up, is the client's mistake on any paged list.
  app.onError((err, c) => {
    if (err instanceof BadCursor) return c.json({ error: err.message }, 400)
    if (err instanceof HTTPException) return err.getResponse()
    console.error(err)

    return c.text("Internal Server Error", 500)
  })

  app.get("/api/health", c => c.json({ ok: true, ...(dir && { dir }), ...(dir && home && { home }) }))

  app.get("/api/version", async c => c.json(await version?.read() ?? {}))

  app.get("/api/skills", c => c.json(skills()))

  app.get("/api/catalog", c => c.json(catalog))

  app.get("/api/channels", c => c.json(channelCatalog(channels)))

  app.get("/api/flows", async c => {
    const entries = await flows.list()
    // A graph read from a file is history too, though it never runs (ADR 0018).
    for (const e of entries) if (e.ok) versions.see(e.flow, { source: "file" })

    const valid = entries.flatMap(e => (e.ok ? [e.flow] : []))
    const usedBy = (id: string) => valid.filter(f => f.nodes.some(n => n.type === "subflow" && n.flow === id)).map(f => f.id)

    return c.json(entries.map(e => ({
      id: e.id, ok: e.ok, name: e.ok ? e.flow.name : e.id, enabled: switches.enabled(e.id), kind: e.ok ? e.flow.kind ?? "flow" : "flow",
      // A Flow without kind may still be a subflow Node's child (ADR 0031), so the editor mustn't take it for an explicit Flow.
      ...(e.ok && e.flow.kind === undefined && { kindless: true }),
      ...(e.ok && { version: e.flow.version }),
      ...(e.ok && resumingIn(e.flow)),
      ...(e.ok && isSubflow(e.flow) && { inputs: manualInputs(e.flow), outputs: e.flow.outputs ?? [], usedBy: usedBy(e.id) }),
    })))
  })

  // Switches a Flow's triggers on or off in this fl0, not in its file, so pausing it needs no review (ADR 0023).
  app.post("/api/flows/:id/enabled", async c => {
    const id = c.req.param("id")
    const body = z.object({ enabled: z.boolean() }).safeParse(await c.req.json().catch(() => undefined))
    if (!body.success) return c.json({ error: "send { enabled: true } or { enabled: false } as JSON" }, 400)
    const entry = await flows.get(id)
    if (!entry) return c.json({ error: `no flow "${id}"` }, 404)
    if (entry.ok && isSubflow(entry.flow)) return c.json({ error: `"${id}" is a Subflow, which no trigger starts, so it has no switch` }, 400)
    try {
      return c.json(switches.set(id, body.data.enabled, loginName()))
    } catch (err) {
      return c.json({ error: (err as Error).message }, 503)
    }
  })

  // Before /api/flows/:id, which would take "stats" for an id; a Flow with that id is still saved and deleted there.
  app.get("/api/flows/stats", async c => {
    const now = new Date()
    const period = parseDays(c.req.query("days"), now)
    if (!period) return c.json({ error: `days takes 7, 30 or all, not ${c.req.query("days")}` }, 400)
    const stats = await readFlowStats({ flows, log: runs?.log, versions, switches }, period.stats, now)

    return c.json(maskDeep(stats, masker(secrets)))
  })

  app.get("/api/flows/:id", async c => {
    const entry = await flows.get(c.req.param("id"))
    if (entry?.ok) versions.see(entry.flow, { source: "file" })

    return entry ? c.json(entry) : c.json({ error: "not found" }, 404)
  })

  // The first queue trigger's tickets, or those of trigger ?node=, as its watcher would take them; a board it can't read is an answer, so the page still shows.
  app.get("/api/flows/:id/queue", async c => {
    const entry = await flows.get(c.req.param("id"))
    if (!entry) return c.json({ error: "not found" }, 404)
    const read = entry.ok ? queueOf(entry.flow, adapters, c.req.query("node")) : undefined
    if (!read) return c.json({ queue: null })
    try {
      return c.json({ queue: await read() })
    } catch (err) {
      return c.json({ error: masker(secrets)((err as Error).message ?? String(err)) })
    }
  })

  // The history outlives the file, so an id with no file still lists what was saved under it; a page at a time, newest first.
  app.get("/api/flows/:id/versions", c => {
    const id = c.req.param("id")
    const page = versions.page(id, pageAsk(c.req.query()))
    const counts = runs ? runs.log.runCounts(id) : []
    // A Run from before Runs named their graph by hash counts for every graph of its version.
    const count = (v: { version: number; hash: string | null }) =>
      counts.filter(r => r.flowVersion === v.version && (!r.flowHash || r.flowHash === v.hash)).reduce((sum, r) => sum + r.runs, 0)

    return c.json({ items: page.items.map(v => ({ ...versionSummary(v), runs: count(v) })), ...(page.next && { next: page.next }) })
  })

  // The fold fl0 scorecard prints, so the canvas shows the same numbers beside each version.
  app.get("/api/flows/:id/scorecard", async c => {
    const id = c.req.param("id")
    const asked = c.req.query("last")
    const last = asked === undefined ? undefined : Number(asked)
    if (last !== undefined && !(Number.isInteger(last) && last > 0)) return c.json({ error: `last takes a positive whole number, not ${asked}` }, 400)
    const rows = runs ? await scorecardOf({ log: runs.log, versions, flowId: id, last, merged: Boolean(c.req.query("merged")) }, readPr) : []

    return c.json({ smallSample: SMALL_SAMPLE, rows })
  })

  app.get("/api/flows/:id/versions/:version", c => {
    const version = Number(c.req.param("version"))
    if (!Number.isInteger(version)) return c.json({ error: "version must be a whole number" }, 400)
    const found = versions.get(c.req.param("id"), version, c.req.query("hash") || undefined)

    return found ? c.json({ ...versionSummary(found), flow: found.flow }) : c.json({ error: "not found" }, 404)
  })

  // Saves an old version as v1 of a new Flow, with its adapter and cron triggers made manual.
  app.post("/api/flows/:id/versions/:version/copy", async c => {
    const version = Number(c.req.param("version"))
    if (!Number.isInteger(version)) return c.json({ ok: false, error: "version must be a whole number" }, 400)
    const body: unknown = await c.req.json().catch(() => undefined)
    if (!isRecord(body) || typeof body.id !== "string") return c.json({ ok: false, error: "the body must name the new Flow's id" }, 400)
    const str = (v: unknown) => (typeof v === "string" ? v : undefined)
    const result = await saveAsNewFlow({ flows, versions }, c.req.param("id"), version, body.id, { hash: str(body.hash), name: str(body.name) })
    if (result.ok) return c.json({ ok: true, flow: result.flow, changedTriggers: result.changedTriggers }, 201)
    if (result.reason === "invalid") return c.json({ ok: false, error: "the copy is not a valid flow", issues: result.issues }, 422)
    const status = result.reason === "exists" ? 409 : result.reason === "not found" ? 404 : result.reason === "unreadable" ? 422 : 400

    return c.json({ ok: false, error: result.message }, status)
  })

  app.put("/api/flows/:id", async c => {
    const id = c.req.param("id")
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ ok: false, error: "the body is not JSON" }, 400)
    }

    // The note belongs to the history row, never to the Flow file.
    const { note, rest: unrestored } = takeNote(body)
    if (note === false) return c.json({ ok: false, error: "note must be a string" }, 400)
    const { restoredFrom, rest } = takeRestoredFrom(unrestored)
    if (restoredFrom === false) return c.json({ ok: false, error: "restoredFrom must name a version" }, 400)
    const restored = restoredFrom ? versions.get(id, restoredFrom.version, restoredFrom.hash) : undefined
    if (restoredFrom && !restored) return c.json({ ok: false, error: `${id} has no version ${restoredFrom.version} to restore` }, 404)
    // A new Flow's first save is sent at version 0, which never existed, so it has no parent.
    const parentVersion = isRecord(rest) && Number.isInteger(rest.version) && (rest.version as number) > 0 ? (rest.version as number) : undefined

    // The draft was loaded from the file at parentVersion, so the file before this save is the parent graph.
    const before = parentVersion === undefined ? undefined : await flows.get(id)
    const parent = before?.ok && before.flow.version === parentVersion ? versions.see(before.flow, { source: "file" }) : undefined
    const result = await flows.save(id, rest)
    if (result.ok) {
      // A restored draft's parent is the old version it was opened from, not the file it replaces.
      if (restored) versions.see(result.flow, { source: "restore", by: osUser(), note, parentVersion: restored.version, ...(restored.hash && { parentHash: restored.hash }) })
      else versions.see(result.flow, { source: "canvas", by: osUser(), note, parentVersion, ...(parent?.hash && { parentHash: parent.hash }) })

      return c.json({ id, ok: true, flow: result.flow })
    }
    if (result.reason === "not found") return c.json({ ok: false, error: `no flow "${id}"` }, 404)
    if (result.reason === "invalid") return c.json({ ok: false, error: "not a valid flow", issues: result.issues }, 422)

    return c.json({ ok: false, error: `flow "${id}" was saved as version ${result.version} since this draft was loaded`, version: result.version }, 409)
  })

  // Nothing is written: the canvas shows the suggestion, and only the person's Accept puts it in the draft.
  app.post("/api/suggest", async c => {
    const body = await c.req.json().catch(() => undefined)
    if (body === undefined) return c.json({ error: "the body is not JSON" }, 400)
    const parsed = SuggestRequest.safeParse(body)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!

      return c.json({ error: issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message }, 400)
    }
    if (!suggest) return c.json({ error: "suggestions aren't set up on this server" }, 503)

    const req = parsed.data
    const kind = kindOf(req.field)
    let text: string
    try {
      text = await suggest({ system: systemPrompt(kind), prompt: userPrompt(req), model: req.model, signal: c.req.raw.signal })
    } catch (err) {
      return c.json({ error: err instanceof SuggestError ? err.message : "Claude couldn't be reached" }, 502)
    }
    const suggestion = parseSuggestion(kind, text, req.context)

    return suggestion.ok ? c.json({ suggestion: suggestion.value }) : c.json({ error: `${suggestion.error}; try again` }, 502)
  })

  // Streams what Claude does as NDJSON; like /api/suggest it writes nothing, and the person's Accept puts the Flow in the draft.
  app.post("/api/suggest/flow", async c => {
    const body = await c.req.json().catch(() => undefined)
    if (body === undefined) return c.json({ error: "the body is not JSON" }, 400)
    const checked = checkFlowRequest(body)
    if (!checked.ok) return c.json({ error: checked.error }, 400)
    if (!suggestFlow) return c.json({ error: "generating a Flow isn't set up on this server" }, 503)

    const ctx = { catalog, channels: channelCatalog(channels), skills: skills(), adapters: suggestFlow.adapters, savedIds: (await flows.list()).map(e => e.id) }
    // A client that goes away, by closing the connection or cancelling the stream, stops Claude.
    const stop = new AbortController()
    const gone = () => stop.abort()
    c.req.raw.signal.addEventListener("abort", gone, { once: true })
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (event: FlowSuggestEvent) => {
          if (!stop.signal.aborted) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
        }
        try {
          await generateFlow(checked.req, ctx, suggestFlow.claude, stop.signal, emit)
        } finally {
          c.req.raw.signal.removeEventListener("abort", gone)
          if (!stop.signal.aborted) controller.close()
        }
      },
      cancel: gone,
    })

    return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-cache" } })
  })

  if (runs) {
    const { engine, log, pinning = currentPinning } = runs
    const load = flowLoader(versions, flows)
    const waits = runs.waits ?? new HumanWaits({ engine, log, load })

    app.post("/api/flows/:id/runs", async c => {
      const id = c.req.param("id")
      const entry = await flows.get(id)
      if (!entry) return c.json({ error: `no flow "${id}"` }, 404)
      if (!entry.ok) return c.json({ error: "not a valid flow", issues: entry.issues }, 422)
      const alone = cantRunAlone(entry.flow)
      if (alone) return c.json({ error: alone }, 409)
      if (needsRelease(entry.flow, pinning())) {
        const error = `${id} works on this checkout's own repo, so run it from a pinned release (pnpm fl0 release <tag>), or set FL0_UNPINNED=1`

        return c.json({ error }, 409)
      }

      const text = await c.req.text()
      let body: { trigger?: unknown; limits?: { budgetUsd?: unknown; nodes?: unknown }; noCache?: unknown } = {}
      try {
        if (text.trim()) body = JSON.parse(text) ?? {}
      } catch {
        return c.json({ error: "the body is not JSON" }, 400)
      }
      if (typeof body !== "object" || Array.isArray(body)) return c.json({ error: "send { trigger, limits?, noCache? } as JSON" }, 400)
      // A bare trigger, the old shape, would otherwise start a Run with no trigger data and no word why.
      const stray = Object.keys(body).filter(k => k !== "trigger" && k !== "limits" && k !== "noCache")
      if (stray.length) return c.json({ error: `send { trigger, limits?, noCache? } as JSON; ${stray.join(", ")} ${stray.length === 1 ? "isn't" : "aren't"} one of them` }, 400)
      if (body.noCache !== undefined && typeof body.noCache !== "boolean") return c.json({ error: "noCache must be true or false" }, 400)
      const limits = body.limits === undefined ? undefined : limitChangeOf(body.limits)
      if (typeof limits === "string") return c.json({ error: limits }, 400)
      const problem = limits && limitProblemOn(entry.flow, 0, limits)
      if (problem) return c.json({ error: problem }, 400)

      const runId = startRun(engine, versions, entry.flow, body.trigger ?? {}, { log: runs.log, limits: runs.limits ?? {} }, !switches.enabled(id), body.noCache === true)
      // Logged before the engine drives the Run, and after fl0.yaml's, so what the person set goes on top.
      if (limits) log.append({ kind: "run.limits", runId, ...limits, by: loginName() })
      // The run outlives the request; its progress is read from the log.
      void waits.track(runId, engine.run(runId, waits.signal(runId)))

      return c.json({ runId }, 202)
    })

    // Answers a waiting human node; like a start, the run goes on after the response.
    app.post("/api/runs/:id/answer", async c => {
      const runId = c.req.param("id")
      const body = (await c.req.json().catch(() => undefined)) as { nodeId?: unknown; answer?: unknown; by?: unknown; wait?: unknown } | undefined
      const answer = readAnswer(body?.answer)
      if (typeof body?.nodeId !== "string" || answer === undefined) return c.json({ error: "the body needs a nodeId and an answer: text, or an object of text" }, 400)
      if (!log.run(runId)) return c.json({ error: "not found" }, 404)
      // `wait` is the seq of the node.waiting the canvas showed, so an answer to an earlier visit's question isn't taken by a later one.
      const wait = Number.isInteger(body.wait) ? (body.wait as number) : undefined
      const offered = await waits.offer(runId, body.nodeId, answer, { channel: "ui", by: typeof body.by === "string" && body.by ? body.by : "canvas", ...(wait !== undefined && { wait }) })
      if (!offered.ok && offered.reason === "bad answer") return c.json({ error: offered.problem }, 400)
      if (!offered.ok && offered.reason === "not waiting") return c.json({ error: `${body.nodeId} is not waiting for an answer` }, 409)
      if (!offered.ok) return c.json({ error: `the answer to run ${runId} can't be delivered to the fl0 process looking after it; try again in a minute` }, 409)
      // Another process holds the run: it takes the answer from fl0.db and resumes the run there.
      if (offered.queued) return c.json({ runId, queued: true, owner: offered.owner }, 202)

      return c.json({ runId }, 202)
    })

    // Stops a Run as `fl0 stop` does; one another process drives stops when that process next looks.
    app.post("/api/runs/:id/stop", async c => {
      const runId = c.req.param("id")
      if (!runs.db) return c.json({ error: "stopping a Run isn't set up on this server" }, 501)
      const body = (await c.req.json().catch(() => undefined)) as { by?: unknown } | undefined
      const stopped = stopRun(runs.db, log, runId, typeof body?.by === "string" && body.by ? body.by : loginName())
      if (stopped.kind === "unknown") return c.json({ error: "not found" }, 404)
      if (stopped.kind === "finished") return c.json({ error: `run ${runId} already ${stopped.status}`, status: stopped.status }, 409)
      if (stopped.kind === "asked") return c.json({ runId, asked: true, owner: stopped.owner }, 202)

      return c.json({ runId, status: "stopped" })
    })

    // Changes a going Run's limits as `fl0 limit` does; one another process drives takes the change when that process next looks.
    app.post("/api/runs/:id/limits", async c => {
      if (!runs.db) return c.json({ error: "changing a Run's limits isn't set up on this server" }, 501)
      const body = (await c.req.json().catch(() => undefined)) as { budgetUsd?: unknown; nodes?: unknown; by?: unknown } | undefined
      const change = limitChangeOf(body)
      if (typeof change === "string") return c.json({ error: change }, 400)
      const by = typeof body?.by === "string" && body.by ? body.by : loginName()
      const limited = await limitRun(runs.db, log, load, c.req.param("id"), change, by)
      switch (limited.kind) {
        case "unknown": return c.json({ error: "not found" }, 404)
        case "ambiguous": return c.json({ error: `${c.req.param("id")} names more than one Run`, matches: limited.matches }, 400)
        case "finished": return c.json({ error: `run ${limited.runId} already ${limited.status}; use fl0 retry to run it again`, status: limited.status }, 409)
        case "refused": return c.json({ error: limited.reason }, 400)
        case "queued": return c.json({ runId: limited.runId, queued: true, owner: limited.owner }, 202)
        case "applied": return c.json({ runId: limited.runId, applied: true, limits: limited.after })
      }
    })

    app.get("/api/runs/:id/limits", async c => {
      const found = await readLimits(log, load, c.req.param("id"))
      if (found.kind === "found") return c.json(found.limits)
      if (found.kind === "unknown") return c.json({ error: "not found" }, 404)
      if (found.kind === "ambiguous") return c.json({ error: `${c.req.param("id")} names more than one Run`, matches: found.matches }, 400)

      return c.json({ error: found.kind === "refused" ? found.reason : "not found" }, 409)
    })

    // Failed Runs nobody dismissed and Runs waiting on a person, for the Runs page's Needs you and the count on its tab.
    const dismissals = new RunDismissals(runs.db ?? log.db)
    const needsYouCache = new Map()
    app.get("/api/needs-you", async c => c.json(maskDeep(await needsYou({ log, dismissals, load, cache: needsYouCache }), masker(secrets))))

    // Takes a Run out of Needs you as it ends now; a retry that ends again brings it back. DELETE undoes it.
    app.post("/api/runs/:id/dismiss", async c => {
      const run = log.run(c.req.param("id"))
      if (!run?.finishedAt) return c.json({ error: "not found" }, 404)
      // The ending the person saw: once the Run was retried and ended again, dismissing the old row would hide the new one unseen.
      const body = (await c.req.json().catch(() => undefined)) as { finishedAt?: unknown } | undefined
      if (typeof body?.finishedAt === "string" && body.finishedAt !== run.finishedAt) return c.json({ error: "the Run ended again since this was listed; look at it again before dismissing" }, 409)
      dismissals.dismiss(run.id, run.finishedAt, loginName())

      return c.body(null, 204)
    })
    app.delete("/api/runs/:id/dismiss", c => {
      dismissals.undo(c.req.param("id"))

      return c.body(null, 204)
    })

    // Retries a Run that didn't succeed, as `fl0 retry` does; the server drives it on after the response.
    app.post("/api/runs/:id/retry", async c => {
      const body = (await c.req.json().catch(() => undefined)) as { from?: unknown; budgetUsd?: unknown; nodes?: unknown; by?: unknown; noCache?: unknown } | undefined
      const ask = retryAskOf(body, typeof body?.by === "string" && body.by ? body.by : loginName())
      if (typeof ask === "string") return c.json({ error: ask }, 400)
      const retried = await retryRun(log, waits, load, c.req.param("id"), ask)
      switch (retried.kind) {
        case "unknown": return c.json({ error: "not found" }, 404)
        case "ambiguous": return c.json({ error: `${c.req.param("id")} names more than one Run`, matches: retried.matches }, 400)
        case "refused": return c.json({ error: retried.reason }, 409)
        case "retrying": {
          const { done: _, ...summary } = retried

          return c.json({ ...summary, summary: formatRetry(retried) }, 202)
        }
      }
    })

    app.get("/api/runs/:id/retry", async c => {
      const found = await readRetryable(log, load, c.req.param("id"))
      if (found.kind === "unknown") return c.json({ error: "not found" }, 404)
      if (found.kind === "ambiguous") return c.json({ error: `${c.req.param("id")} names more than one Run`, matches: found.matches }, 400)
      if (found.kind !== "found") return c.json({ retryable: false, reason: found.kind === "refused" ? found.reason : "" })
      const { ok, ...rest } = found.retryable

      return c.json({ runId: found.runId, retryable: ok, ...rest, keptBy: found.keptBy, cause: found.cause, causeText: found.causeText, ...(found.pr && { pr: found.pr }) })
    })

    // With each Run's spend, budget in force, last event and retries, so the Runs list draws its meters without a request per Run.
    // A Run's subject and reason can quote a secret, so the list is masked as a Run is.
    const mask = masker(secrets)
    const shown = async (listed: RunSummary[]) => {
      const activity = log.activity(listed.map(r => r.id))

      return (await runsWithSpend(log, load, listed)).map(r => maskDeep({ ...r, ...activity.get(r.id) }, mask))
    }
    // The folder's agent slots in use, for the Flows page; max is left out when fl0.yaml sets no limit.
    app.get("/api/agents/slots", c => c.json(slotsInUse({ log, versions }, runs.agents ?? {})))

    // A page of Runs, newest first, with since to poll from; ?since= instead answers only the Runs with events after it.
    app.get("/api/runs", async c => {
      const query = c.req.query()
      const status = listOf(query.status)
      const days = Number(query.days)
      const filter: RunFilter = {
        ...(query.q && { q: query.q, flowNames: Object.fromEntries((await flows.list()).flatMap(e => (e.ok ? [[e.id, e.flow.name]] : []))) }),
        ...(Number.isInteger(days) && days > 0 && { since: startOfPeriod(days, new Date()) }),
        ...(query.flow && { flowId: query.flow }), ...(query.run && { runId: query.run }), ...(status && { status }),
      }
      if (query.since !== undefined) {
        const changed = log.runsSince(query.since, filter, PAGE_MAX)

        return c.json({ ...changed, items: await shown(changed.items) })
      }
      const since = log.sinceNow()
      const page = log.runsPage(filter, pageAsk(query))

      return c.json({ items: await shown(log.withFamilies(page.items)), ...(page.next && { next: page.next }), since })
    })

    // The Logs page: Runs from their events, and the watcher's own lines, filtered and paged by cursor.
    const sources = logSources(versions, runs, mask)
    app.get("/api/logs", c => c.json(buildLogs(sources, parseLogFilter(c.req.query()))))

    // A Node's whole output, masked, behind the Logs page's "show all".
    app.get("/api/runs/:id/nodes/:nodeId/output", c => {
      const events = log.read(c.req.param("id"))
      if (!events.length) return c.json({ error: "not found" }, 404)

      return c.json({ output: nodeOutput(events, c.req.param("nodeId"), mask) })
    })

    // A Node's attempts, oldest first, each with its input, outcome and first page of log; ?cursor= answers the next page of one attempt's log.
    app.get("/api/runs/:id/nodes/:nodeId/attempts", c => {
      const events = log.read(c.req.param("id"))
      if (!events.length) return c.json({ error: "not found" }, 404)
      const ask = pageAsk(c.req.query())
      const nodeId = c.req.param("nodeId")
      if (ask.cursor) return c.json(attemptLogPage(events, nodeId, mask, { ...ask, cursor: ask.cursor }))

      return c.json({ items: attemptsOf(events, nodeId, mask, ask.limit, id => log.read(id)) })
    })

    app.get("/api/runs/:id", c => {
      const id = c.req.param("id")
      const summary = log.run(id)

      return summary ? c.json(maskDeep({ ...summary, events: log.read(id) }, mask)) : c.json({ error: "not found" }, 404)
    })

    // The Flow as the run ran it; the file as it is now when that version was never recorded.
    app.get("/api/runs/:id/flow", async c => {
      const id = c.req.param("id")
      const summary = log.run(id)
      if (!summary) return c.json({ error: "not found" }, 404)

      const flow = (summary.flowHash && versions.get(summary.flowId, summary.flowVersion, summary.flowHash)?.flow) || versions.forRun(id) || versions.get(summary.flowId, summary.flowVersion)?.flow
      if (flow) return c.json({ flow, exact: true })

      const entry = await flows.get(summary.flowId)
      if (!entry?.ok) return c.json({ error: `no flow "${summary.flowId}" for run ${id}` }, 404)

      return c.json({ flow: entry.flow, exact: false })
    })
  }

  return app
}

// The app plus /ws/runs/:id, which replays a run's events, streams new ones, those other processes such as fl0 watch write too, and closes after run.finished.
export function createServer(deps: AppDeps): { app: Hono; injectWebSocket: NodeWebSocket["injectWebSocket"] } {
  const app = createApp(deps)
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app })
  const log = deps.runs?.log
  const mask = masker(deps.secrets)

  app.get("/ws/runs/:id", upgradeWebSocket(c => {
    const runId = c.req.param("id")!
    let unsubscribe = () => {}
    let timer: ReturnType<typeof setInterval> | undefined
    let closed = false
    const stop = () => {
      closed = true
      unsubscribe()
      clearInterval(timer)
    }

    return {
      onOpen: (_event, ws) => {
        if (!log) return ws.close(1011, "no engine")

        const past = log.read(runId)
        if (!past.length) return ws.close(4404, "no such run")
        // A run.finished from before a retry is replayed but doesn't end the socket (ADR 0015).
        const retried = past.findLast(e => e.kind === "run.retried")?.seq ?? 0
        // Every Event is sent in seq order, once: seq is one counter over all Runs, committed one write at a time.
        let last = 0
        const send = (e: Stamped) => {
          if (closed || e.seq <= last) return
          ws.send(JSON.stringify(maskDeep(e, mask)))
          last = e.seq
          if (e.kind === "run.finished" && e.seq > retried) {
            stop()
            ws.close(1000, "run finished")
          }
        }
        // Reads the database, not the Event notified, so one another process committed just before ours isn't skipped.
        const pull = () => {
          if (closed) return
          try {
            log.read(runId, last).forEach(send)
          } catch (err) {
            // A failed read would otherwise throw from the timer or listener and end the whole server; it ends only this socket.
            stop()
            console.error(`/ws/runs/${runId}: ${(err as Error).message}`)
            ws.close(1011, "could not read the run")
          }
        }

        past.forEach(send)
        if (closed || endOf(past)) return stop()
        // Our own Events arrive at once; another process's within followMs, as SqliteEventLog notifies only its own process.
        unsubscribe = log.subscribe(runId, () => pull())
        timer = setInterval(pull, deps.followMs ?? 1000)
        // Catches what was written between the first read and the subscribe.
        pull()
      },
      onClose: () => stop(),
    }
  }))

  // The Logs page's live lines, filtered as GET /api/logs is: each Run with new events, whole, and each new watcher line, as { entries }.
  const sources = deps.runs && logSources(deps.versions, deps.runs, mask)
  app.get("/ws/logs", upgradeWebSocket(c => {
    const filter = parseLogFilter(c.req.query())
    let timer: ReturnType<typeof setInterval> | undefined

    return {
      onOpen: (_event, ws) => {
        if (!sources) return ws.close(1011, "no engine")
        const follower = new LogFollower(sources, filter)
        // A failed read would otherwise throw from the timer and end the whole server; it ends only this socket.
        timer = setInterval(() => {
          try {
            const entries = follower.tick()
            if (entries.length) ws.send(JSON.stringify({ entries }))
          } catch (err) {
            clearInterval(timer)
            console.error(`/ws/logs: ${(err as Error).message}`)
            ws.close(1011, "could not read the logs")
          }
        }, deps.followMs ?? 1000)
      },
      onClose: () => clearInterval(timer),
    }
  }))

  return { app, injectWebSocket }
}
