import { and, asc, desc, eq, gt, gte, inArray, lt, max, or, sql, type SQL } from "drizzle-orm"
import { Listeners, type CacheHit, type CacheQuery, type EventLog, type Listener, type RunEvent, type RunParent, type RunStatus, type Stamped } from "@fl0/engine"
import type { Db } from "./client.ts"
import { decodeCursor, encodeCursor, isWhole, pageOf, type Page, type PageAsk } from "./page.ts"
import { catchUpRuns, lastEventSeq, runStatsRows } from "./runs-table.ts"
import { events, runs, runsSeen } from "./schema.ts"
import { contains } from "./watcher-lines.ts"

export type RunSummary = {
  id: string
  flowId: string
  flowVersion: number
  // The graph the run started on, by hash; Runs from before ADR 0018 have none.
  flowHash?: string
  status: RunStatus | "running" | "waiting"
  startedAt: string
  finishedAt?: string
  // Set while the Run waits for a time, as for a usage limit's reset, rather than for a person: it goes on by itself then.
  pausedUntil?: string
  // Why the run ended as it did, such as who stopped it.
  reason?: string
  // Set when the run spent past its budget, so the list shows the overrun.
  overspentUsd?: number
  // What every attempt of its Nodes cost, those a retry set aside too.
  costUsd?: number
  // What the run is about, from its trigger: a ticket, a pull request or a schedule.
  subject?: string
  // The Run and subflow node that started this one as a child Run.
  parent?: RunParent
}

export type ChildEnd = { endNodeId?: string; endReason?: string; pr?: number }

// What narrows the Runs listed, in the query, so a filtered page doesn't summarise every Run; runId matches by prefix, runIds exactly.
// before and since bound when a Run started, in epoch ms: before leaves its own instant out, since keeps it.
// q's words must each be in the Run's subject, id or Flow id, or in its Flow's name where flowNames gives one by id.
export type RunFilter = { q?: string; flowNames?: Record<string, string>; flowId?: string; flowVersion?: number; runId?: string; runIds?: string[]; before?: number; since?: number; status?: string[] }

// A listed Run and the cursor that resumes the list after it.
export type RunAt = { run: RunSummary; cursor: string }

// What GET /api/runs?since= answers: the Runs with events since, or reset when too many changed to send.
export type RunsSince = { items: RunSummary[]; since: string; reset?: true }

// A Run's place in the list is its run.started seq: unique, and never taken by a Run that starts later.
const runCursor = (seq: number) => encodeCursor({ s: seq })
const runSeq = (cursor: string) => decodeCursor<{ s: number }>(cursor, (k): k is { s: number } => isWhole(k.s)).s
const sinceToken = (seq: number) => encodeCursor({ e: seq })
const sinceSeq = (token: string) => decodeCursor<{ e: number }>(token, (k): k is { e: number } => isWhole(k.e)).e

const wordsOf = (q = "") => q.toLowerCase().split(/\s+/).filter(Boolean)

function holds(word: string, flowNames: Record<string, string> = {}): SQL | undefined {
  const named = Object.keys(flowNames).filter(id => flowNames[id]!.toLowerCase().includes(word))

  return or(...[runs.subject, runs.id, runs.flowId].map(column => sql`lower(${column}) like ${contains(word)} escape '\\'`), named.length ? inArray(runs.flowId, named) : undefined)
}

type RunRow = typeof runs.$inferSelect

const summaryOf = (row: RunRow): RunSummary => ({
  id: row.id,
  flowId: row.flowId,
  flowVersion: row.flowVersion,
  ...(row.flowHash && { flowHash: row.flowHash }),
  startedAt: row.startedAt,
  ...(row.costUsd !== null && { costUsd: row.costUsd }),
  ...(row.subject && { subject: row.subject }),
  ...(row.parent ? { parent: row.parent as RunParent } : {}),
  status: row.status as RunSummary["status"],
  ...(row.finishedAt && { finishedAt: row.finishedAt }),
  ...(row.pausedUntil && { pausedUntil: row.pausedUntil }),
  ...(row.reason && { reason: row.reason }),
  ...(row.overspentUsd !== null && { overspentUsd: row.overspentUsd }),
})

type Started = Extract<RunEvent, { kind: "run.started" }>

export class SqliteEventLog implements EventLog {
  private listeners = new Listeners()

  // now stamps each event; tests set it.
  constructor(readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  append(event: RunEvent): Stamped {
    const at = this.now().toISOString()
    // The Run's row moves with its event, in one transaction, so no crash leaves the list behind the events (ADR 0020).
    const seq = this.db.transaction(tx => {
      const { seq } = tx
        .insert(events)
        .values({ runId: event.runId, kind: event.kind, nodeId: "nodeId" in event ? event.nodeId : null, payload: event, at })
        .returning({ seq: events.seq })
        .get()
      catchUpRuns(tx, seq, { event, at })

      return seq
    })

    const stamped = { ...event, seq, at }
    this.listeners.notify(stamped)

    return stamped
  }

  // Read down the (run_id, seq) index, so a follower asking after a seq reads only the new rows.
  read(runId: string, afterSeq?: number): Stamped[] {
    return this.db
      .select()
      .from(events)
      .where(and(eq(events.runId, runId), afterSeq === undefined ? undefined : gt(events.seq, afterSeq)))
      .orderBy(asc(events.seq))
      .all()
      .map(row => ({ ...(row.payload as RunEvent), seq: row.seq, at: row.at }))
  }

  // How a Run was started, without reading the rest of its log.
  started(runId: string): Started | undefined {
    const row = this.db.select({ payload: events.payload }).from(events).where(and(eq(events.runId, runId), eq(events.kind, "run.started"))).limit(1).get()

    return row?.payload as Started | undefined
  }

  children(runId: string): Stamped<Started>[] {
    return this.db
      .select()
      .from(events)
      .where(and(eq(events.kind, "run.started"), sql`json_extract(${events.payload}, '$.parent.runId') = ${runId}`))
      .orderBy(asc(events.seq))
      .all()
      .map(row => ({ ...(row.payload as Started), seq: row.seq, at: row.at }))
  }

  // The newest attempt of the Node with the key that ran its command, in a Run of the same Flow version (and graph, when both have a hash).
  cacheHit(q: CacheQuery): CacheHit | undefined {
    this.catchUp()
    const sameFlow = this.db.select({ id: runs.id }).from(runs).where(and(
      eq(runs.flowId, q.flowId),
      eq(runs.flowVersion, q.flowVersion),
      ...(q.flowHash ? [or(sql`${runs.flowHash} IS NULL`, eq(runs.flowHash, q.flowHash))!] : []),
    ))
    const row = this.db.select().from(events).where(and(
      inArray(events.runId, sameFlow),
      inArray(events.kind, ["node.finished", "node.failed"]),
      eq(events.nodeId, q.nodeId),
      sql`json_extract(${events.payload}, '$.cacheKey') = ${q.cacheKey}`,
      sql`json_extract(${events.payload}, '$.cached') IS NULL`,
    )).orderBy(desc(events.seq)).limit(1).get()

    return row && ({ ...(row.payload as RunEvent), seq: row.seq, at: row.at } as CacheHit)
  }

  // The seq of the last event, 0 when none: where a follower starts.
  lastSeq(): number {
    return this.db.select({ seq: max(events.seq) }).from(events).get()?.seq ?? 0
  }

  // The Runs with events after seq, and the last seq: how a follower in one process sees what another appended.
  touchedSince(seq: number): { runIds: string[]; seq: number } {
    const rows = this.db.select({ runId: events.runId, seq: max(events.seq) }).from(events).where(gt(events.seq, seq)).groupBy(events.runId).all()

    return { runIds: rows.map(r => r.runId), seq: rows.reduce((last, r) => Math.max(last, r.seq ?? 0), seq) }
  }

  // Every Run started since a time, with its node figures, for Flow stats; the runs table only, never the events.
  stats(filter: { since?: string } = {}): ReturnType<typeof runStatsRows> {
    this.catchUp()
    // One read transaction, so the Runs, nodes and last starts are the same snapshot.
    return this.db.transaction(tx => runStatsRows(tx, filter))
  }

  // Read from the runs table append keeps, newest first; runsFromEvents builds the same list from the events alone (ADR 0020).
  runs(filter: RunFilter = {}): RunSummary[] {
    return this.select(filter).map(summaryOf)
  }

  run(id: string): RunSummary | undefined {
    return this.runs({ runIds: [id] })[0]
  }

  // At most limit Runs after the cursor, each with the cursor after it; read down the started_seq index, so a page costs the same however long the history.
  runsAfter(filter: RunFilter, { limit, cursor }: PageAsk): RunAt[] {
    const below = cursor === undefined ? undefined : runSeq(cursor)

    return this.select(filter, { below, limit }).map(row => ({ run: summaryOf(row), cursor: runCursor(row.startedSeq) }))
  }

  runsPage(filter: RunFilter, { limit, cursor }: PageAsk): Page<RunSummary> {
    return pageOf(this.runsAfter(filter, { limit: limit + 1, cursor }), limit, r => r.run, r => r.cursor)
  }

  // Runs with the rest of each one's family that they leave out, so no child is listed without its parent, nor a Run with only some of its rounds.
  withFamilies(listed: RunSummary[]): RunSummary[] {
    const all = new Map(listed.map(r => [r.id, r]))
    const add = (found: RunSummary[]) => {
      for (const run of found) if (!all.has(run.id)) all.set(run.id, run)
    }

    // Parents first, as a parent can start hours before the child a page reaches, then every child under them.
    const missingParents = (of: RunSummary[]) => [...new Set(of.flatMap(r => (r.parent && !all.has(r.parent.runId) ? [r.parent.runId] : [])))]
    for (let ids = missingParents(listed); ids.length;) {
      const parents = this.runs({ runIds: ids })
      add(parents)
      ids = missingParents(parents)
    }

    const parentId = sql<string>`json_extract(${runs.parent}, '$.runId')`
    for (let ids = [...all.keys()]; ids.length;) {
      const children = this.db.select().from(runs).where(inArray(parentId, ids)).orderBy(desc(runs.startedSeq)).all().map(summaryOf)
      add(children)
      ids = children.map(r => r.id)
    }

    return [...all.values()]
  }

  // Where the log ends now, for a later runsSince; read before a page, so an event landing during the read is sent again rather than missed.
  sinceNow(): string {
    return sinceToken(this.lastSeq())
  }

  // The Runs with an event after the token, newest first, and the token to look from next; past max, only reset, so the caller reads afresh.
  runsSince(token: string, filter: RunFilter, max: number): RunsSince {
    const touched = this.touchedSince(sinceSeq(token))
    const since = sinceToken(touched.seq)
    if (touched.runIds.length > max) return { items: [], since, reset: true }

    return { items: touched.runIds.length ? this.runs({ ...filter, runIds: touched.runIds }) : [], since }
  }

  // The providers whose usage has run out, as the last agents to start found, each with when it resets (epoch ms); a limit on one model alone isn't the provider's.
  usageLimits(): Map<string, number> {
    const field = (name: string) => sql<string>`json_extract(${events.payload}, ${`$.${name}`})`
    const rows = this.db.select({ provider: field("provider"), until: sql<string>`max(${field("until")})` }).from(events)
      .where(and(eq(events.kind, "node.retrying"), gt(field("until"), this.now().toISOString()), sql`${field("oneModel")} is null`)).groupBy(field("provider")).all()

    return new Map(rows.map(r => [r.provider, Date.parse(r.until)]))
  }

  // How many Runs each version and graph of a Flow has had, counted on the runs table's Flow index.
  runCounts(flowId: string): { flowVersion: number; flowHash: string | null; runs: number }[] {
    this.catchUp()

    return this.db.select({ flowVersion: runs.flowVersion, flowHash: runs.flowHash, runs: sql<number>`count(*)` }).from(runs)
      .where(eq(runs.flowId, flowId)).groupBy(runs.flowVersion, runs.flowHash).all()
  }

  private select({ q, flowNames, flowId, flowVersion, runId, runIds, before, since, status }: RunFilter, { below, limit }: { below?: number; limit?: number } = {}): RunRow[] {
    this.catchUp()
    if (runIds && !runIds.length) return []
    if (status && !status.length) return []
    const where = [
      flowId !== undefined && eq(runs.flowId, flowId),
      flowVersion !== undefined && eq(runs.flowVersion, flowVersion),
      // A prefix as a range, so it is found on the id's own index.
      runId !== undefined && and(gte(runs.id, runId), lt(runs.id, `${runId}\uffff`)),
      runIds !== undefined && inArray(runs.id, runIds),
      before !== undefined && lt(runs.startedAt, new Date(before).toISOString()),
      since !== undefined && gte(runs.startedAt, new Date(since).toISOString()),
      status !== undefined && inArray(runs.status, status),
      below !== undefined && lt(runs.startedSeq, below),
      ...wordsOf(q).map(word => holds(word, flowNames)),
    ].filter((w): w is SQL => Boolean(w))
    const query = this.db.select().from(runs).where(and(...where)).orderBy(desc(runs.startedSeq))

    return limit === undefined ? query.all() : query.limit(limit).all()
  }

  // For each listed child Run, the End Node it last reached, that Node's reason, and the last pull request its outputs link to, for its outcome in the Runs list.
  childEnds(runIds: string[]): Map<string, ChildEnd> {
    if (!runIds.length) return new Map()
    this.catchUp()
    const children = this.db.select({ id: runs.id }).from(runs).where(and(inArray(runs.id, runIds), sql`${runs.parent} is not null`)).all().map(r => r.id)
    // The + keeps SQLite off the kind index, which would search every Run's events rather than this one's.
    const ofKind = (kind: RunEvent["kind"]) => sql`+${events.kind} = ${kind}`
    const finished = (run: string, also: SQL) => this.db.select({ payload: events.payload }).from(events)
      .where(and(eq(events.runId, run), ofKind("node.finished"), also)).orderBy(desc(events.seq)).limit(1).get()?.payload as { nodeId: string; output?: { reason?: string } } | undefined

    return new Map(children.map(id => {
      const end = finished(id, sql`json_extract(${events.payload}, '$.output.outcome') is not null`)
      // Links to the pull request itself, not to a review or comment on it.
      // A pull request its trigger Node, always its first, hands in is the parent's, however often later Nodes repeat it.
      const linked = this.db.select({ nodeId: events.nodeId, payload: events.payload }).from(events)
        .where(and(eq(events.runId, id), ofKind("node.finished"), sql`json_extract(${events.payload}, '$.output') like '%/pull/%'`)).orderBy(asc(events.seq)).all()
      const first = this.db.select({ nodeId: events.nodeId }).from(events).where(and(eq(events.runId, id), ofKind("node.started"))).orderBy(asc(events.seq)).limit(1).get()?.nodeId
      const prs = (rows: typeof linked) => rows.flatMap(r => [...JSON.stringify((r.payload as { output?: unknown }).output ?? "").matchAll(/\/pull\/(\d+)(?![\d#/])/g)].map(m => Number(m[1])))
      const handed = new Set(prs(linked.filter(r => r.nodeId === first)))
      const pr = prs(linked.filter(r => r.nodeId !== first)).filter(n => !handed.has(n)).at(-1)

      return [id, { ...(end && { endNodeId: end.nodeId }), ...(end?.output?.reason && { endReason: end.output.reason }), ...(pr !== undefined && { pr }) }]
    }))
  }

  // Each listed Run's spend, as RunState sums it, and the Run budget its latest run.limits set, from the runs table; spendingFromEvents is the same from the events.
  spending(runIds?: string[]): Map<string, { spentUsd: number; budgetUsd?: number }> {
    this.catchUp()
    if (runIds && !runIds.length) return new Map()
    const mine = runIds ? inArray(runs.id, runIds) : undefined

    return new Map(this.db.select({ id: runs.id, spentUsd: runs.spentUsd, budgetUsd: runs.budgetUsd }).from(runs).where(mine).all().map(({ id, spentUsd, budgetUsd }) =>
      // Rounded, as sums of floats drift.
      [id, { spentUsd: Math.round(spentUsd * 1e6) / 1e6, ...(budgetUsd !== null && { budgetUsd }) }]))
  }

  // When each Run last logged anything, and how many times it was retried, a Run never retried left without a count.
  activity(runIds: string[]): Map<string, { lastEventAt: string; retries?: number }> {
    if (!runIds.length) return new Map()
    const last = this.db.select({ seq: max(events.seq) }).from(events).where(inArray(events.runId, runIds)).groupBy(events.runId)
    const retries = new Map(this.db.select({ runId: events.runId, count: sql<number>`count(*)` }).from(events).where(eq(events.kind, "run.retried")).groupBy(events.runId).all().map(r => [r.runId, r.count]))

    return new Map(this.db.select({ runId: events.runId, at: events.at }).from(events).where(inArray(events.seq, last)).all().map(({ runId, at }) => {
      const count = retries.get(runId)

      return [runId, { lastEventAt: at, ...(count && { retries: count }) }]
    }))
  }

  // The Runs with any event of these kinds, such as a failed Node, so a level filter reads only the Runs it may show; runIds bounds the search.
  runsWith(kinds: string[], runIds?: string[]): Set<string> {
    if (runIds && !runIds.length) return new Set()
    const where = and(inArray(events.kind, kinds), runIds ? inArray(events.runId, runIds) : undefined)
    return new Set(this.db.selectDistinct({ runId: events.runId }).from(events).where(where).all().map(r => r.runId))
  }

  // Takes in events an older fl0 appended since this table's mark, so a mixed-version window heals as the event-built list did.
  private catchUp() {
    const seen = this.db.select({ seq: runsSeen.seq }).from(runsSeen).get()?.seq
    if (seen !== undefined && seen >= this.lastSeq()) return
    this.db.transaction(tx => catchUpRuns(tx, lastEventSeq(tx)), { behavior: "immediate" })
  }

  subscribe(runId: string, listener: Listener): () => void {
    return this.listeners.add(runId, listener)
  }
}
