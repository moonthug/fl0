import { and, asc, desc, eq, gt, inArray, isNull, lt, max, sql, type SQL } from "drizzle-orm"
import { Listeners, type EventLog, type Listener, type RunEvent, type RunParent, type RunStatus, type Stamped } from "@fl0/engine"
import type { Db } from "./client.ts"
import { runSubject } from "./run-subject.ts"
import { events, runs } from "./schema.ts"

export type RunSummary = {
  id: string
  flowId: string
  flowVersion: number
  // The graph the run started on, by hash; Runs from before ADR 0018 have none.
  flowHash?: string
  status: RunStatus | "running" | "waiting"
  startedAt: string
  finishedAt?: string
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

// What narrows the Runs listed, in the query, so a filtered page doesn't summarise every Run; runId matches by prefix, runIds exactly.
export type RunFilter = { flowId?: string; runId?: string; runIds?: string[]; before?: number }

type Started = Extract<RunEvent, { kind: "run.started" }>

const COSTED = new Set(["node.finished", "node.failed", "node.retrying"])

export class SqliteEventLog implements EventLog {
  private listeners = new Listeners()

  constructor(private readonly db: Db) {}

  append(event: RunEvent): Stamped {
    const at = new Date().toISOString()
    // The Run's row moves with its event, in one transaction, so no crash leaves the list behind the events (ADR 0020).
    const seq = this.db.transaction(tx => {
      const { seq } = tx
        .insert(events)
        .values({ runId: event.runId, kind: event.kind, nodeId: "nodeId" in event ? event.nodeId : null, payload: event, at })
        .returning({ seq: events.seq })
        .get()
      keepRun(tx, event, seq, at)

      return seq
    })

    const stamped = { ...event, seq, at }
    this.listeners.notify(stamped)

    return stamped
  }

  read(runId: string): Stamped[] {
    return this.db
      .select()
      .from(events)
      .where(eq(events.runId, runId))
      .orderBy(asc(events.seq))
      .all()
      .map(row => ({ ...(row.payload as RunEvent), seq: row.seq, at: row.at }))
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

  // The seq of the last event, 0 when none: where a follower starts.
  lastSeq(): number {
    return this.db.select({ seq: max(events.seq) }).from(events).get()?.seq ?? 0
  }

  // The Runs with events after seq, and the last seq: how a follower in one process sees what another appended.
  touchedSince(seq: number): { runIds: string[]; seq: number } {
    const rows = this.db.select({ runId: events.runId, seq: max(events.seq) }).from(events).where(gt(events.seq, seq)).groupBy(events.runId).all()

    return { runIds: rows.map(r => r.runId), seq: rows.reduce((last, r) => Math.max(last, r.seq ?? 0), seq) }
  }

  // Read from the runs table append keeps, newest first; runsFromEvents builds the same list from the events alone (ADR 0020).
  runs({ flowId, runId, runIds, before }: RunFilter = {}): RunSummary[] {
    if (runIds && !runIds.length) return []
    const where = [
      flowId !== undefined && eq(runs.flowId, flowId),
      runId !== undefined && sql`substr(${runs.id}, 1, ${runId.length}) = ${runId}`,
      runIds !== undefined && inArray(runs.id, runIds),
      before !== undefined && lt(runs.startedAt, new Date(before).toISOString()),
    ].filter((w): w is SQL => Boolean(w))

    return this.db.select().from(runs).where(and(...where)).orderBy(desc(runs.startedSeq)).all().map(row => ({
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
      ...(row.reason && { reason: row.reason }),
      ...(row.overspentUsd !== null && { overspentUsd: row.overspentUsd }),
    }))
  }

  // Each listed Run's spend, as RunState sums it, and the Run budget its latest run.limits set, from the runs table; spendingFromEvents is the same from the events.
  spending(): Map<string, { spentUsd: number; budgetUsd?: number }> {
    return new Map(this.db.select({ id: runs.id, spentUsd: runs.spentUsd, budgetUsd: runs.budgetUsd }).from(runs).all().map(({ id, spentUsd, budgetUsd }) =>
      // Rounded, as sums of floats drift.
      [id, { spentUsd: Math.round(spentUsd * 1e6) / 1e6, ...(budgetUsd !== null && { budgetUsd }) }]))
  }

  // The Runs with any event of these kinds, such as a failed Node, so a level filter reads only the Runs it may show; runIds bounds the search.
  runsWith(kinds: string[], runIds?: string[]): Set<string> {
    if (runIds && !runIds.length) return new Set()
    const where = and(inArray(events.kind, kinds), runIds ? inArray(events.runId, runIds) : undefined)
    return new Set(this.db.selectDistinct({ runId: events.runId }).from(events).where(where).all().map(r => r.runId))
  }

  subscribe(runId: string, listener: Listener): () => void {
    return this.listeners.add(runId, listener)
  }
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0]

// The runs row's share of one event; events of a Run with no run.started change nothing, as such a Run isn't listed.
function keepRun(tx: Tx, event: RunEvent, seq: number, at: string) {
  const mine = eq(runs.id, event.runId)
  if (event.kind === "run.started") {
    const { runId, flowId, flowVersion, flowHash, trigger, parent } = event
    tx.insert(runs).values({ id: runId, startedSeq: seq, flowId, flowVersion, flowHash: flowHash ?? null, subject: runSubject(trigger) ?? null, parent: parent ?? null, status: "running", startedAt: at, spentUsd: (event as { costUsd?: number }).costUsd ?? 0 }).onConflictDoNothing().run()
    return
  }
  if (event.kind === "run.finished") {
    tx.update(runs).set({ status: event.status, finishedAt: at, reason: event.reason ?? null, overspentUsd: event.overspentUsd ?? null }).where(mine).run()
    return
  }
  // A retried Run is going again until it finishes again (ADR 0015).
  if (event.kind === "run.retried") {
    tx.update(runs).set({ status: "running", finishedAt: null, reason: null, overspentUsd: null }).where(mine).run()
    return
  }
  if (event.kind === "run.limits" && event.budgetUsd !== undefined) tx.update(runs).set({ budgetUsd: event.budgetUsd }).where(mine).run()
  const costUsd = COSTED.has(event.kind) ? (event as { costUsd?: number }).costUsd ?? 0 : undefined
  if (costUsd !== undefined) tx.update(runs).set({ costUsd: sql`coalesce(${runs.costUsd}, 0) + ${costUsd}`, spentUsd: sql`${runs.spentUsd} + ${costUsd}` }).where(mine).run()
  const status = event.kind === "run.waiting" || event.kind === "node.waiting" ? "waiting" : "running"
  tx.update(runs).set({ status }).where(and(mine, isNull(runs.finishedAt), sql`${runs.status} <> ${status}`)).run()
}
