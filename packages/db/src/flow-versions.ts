import { createHash } from "node:crypto"
import { and, asc, desc, eq, getTableColumns, isNull, sql, type SQL } from "drizzle-orm"
import { Flow, canonicalFlow } from "@fl0/graph"
import type { Db } from "./client.ts"
import { decodeCursor, encodeCursor, isWhole, pageOf, type Page, type PageAsk } from "./page.ts"
import { flows, runFlows } from "./schema.ts"

export type FlowSource = "canvas" | "file" | "git" | "restore" | "run"

// Where a version came from; the rest of the history row is filled from the Flow itself.
// savedAt defaults to now; a version read from git carries its commit's time and sha.
export type VersionOrigin = { source: FlowSource; by?: string; note?: string; parentId?: string; parentVersion?: number; parentHash?: string; savedAt?: string; commit?: string }

export type FlowVersion = {
  id: string
  version: number
  flow: Flow
  // Null only for a row from before graphs were hashed whose graph no longer parses.
  hash: string | null
  savedAt: string
  source: FlowSource | null
  by: string | null
  note: string | null
  // The other Flow this one was copied from; null when the parent is an earlier version of the same Flow.
  parentId: string | null
  parentVersion: number | null
  parentHash: string | null
  commit: string | null
}

// A version as the history lists it, without its graph.
export type FlowVersionSummary = Omit<FlowVersion, "id" | "flow">

// What tells one graph from another: the first 12 hex characters of the sha256 of its canonical form (ADR 0018).
export const flowHash = (flow: Flow): string => createHash("sha256").update(canonicalFlow(flow)).digest("hex").slice(0, 12)

type Row = typeof flows.$inferSelect & { rowid: number }

// A version's place in the history: newest version first, then each version's graphs in the order they were seen.
type VersionKey = { v: number; s: string; r: number }
const versionKey = (cursor: string) => decodeCursor<VersionKey>(cursor, (k): k is VersionKey => isWhole(k.v) && typeof k.s === "string" && isWhole(k.r))

// Every graph seen for every Flow, told apart by version and hash; the file is the live one, these rows are its history.
export class FlowVersions {
  constructor(private readonly db: Db) {}

  // Records the graph unless the history has its (id, version, hash), and returns the stored row: the unique index settles two processes racing.
  see(flow: Flow, origin: VersionOrigin): FlowVersion {
    // Rows from before graphs were hashed get theirs first, so seeing their graph again doesn't record it twice.
    this.select(and(eq(flows.id, flow.id), eq(flows.version, flow.version), isNull(flows.hash)))
    const hash = flowHash(parsed(flow))
    this.db
      .insert(flows)
      .values({
        id: flow.id,
        version: flow.version,
        graph: flow,
        hash,
        savedAt: origin.savedAt ?? new Date().toISOString(),
        source: origin.source,
        by: origin.by ?? null,
        note: origin.note ?? null,
        parentId: origin.parentId ?? null,
        parentVersion: origin.parentVersion ?? null,
        parentHash: origin.parentHash ?? null,
        commit: origin.commit ?? null,
      })
      .onConflictDoNothing()
      .run()

    return this.get(flow.id, flow.version, hash)!
  }

  // Kept for Runs started before run.started named its graph by hash; new Runs don't pin.
  pinRun(runId: string, flow: Flow): void {
    this.db.insert(runFlows).values({ runId, graph: flow }).onConflictDoNothing().run()
  }

  forRun(runId: string): Flow | undefined {
    const row = this.db.select().from(runFlows).where(eq(runFlows.runId, runId)).get()

    return row && parsed(row.graph)
  }

  list(id: string): FlowVersion[] {
    return this.select(eq(flows.id, id), desc(flows.version))
  }

  // A page of list(id), in its order, keyed on where the last version sat so a save while paging doesn't shift the next page.
  page(id: string, { limit, cursor }: PageAsk): Page<FlowVersion> {
    const at = cursor === undefined ? undefined : versionKey(cursor)
    const after = at && sql`(${flows.version} < ${at.v} OR (${flows.version} = ${at.v} AND (${flows.savedAt}, rowid) > (${at.s}, ${at.r})))`
    const rows = this.rows(and(eq(flows.id, id), after), desc(flows.version), limit + 1)

    return pageOf(rows, limit, row => this.toVersion(row), row => encodeCursor({ v: row.version, s: row.savedAt, r: row.rowid }))
  }

  // With a hash, that graph; without one, the first graph seen for the version.
  get(id: string, version: number, hash?: string): FlowVersion | undefined {
    const same = and(eq(flows.id, id), eq(flows.version, version))

    return this.select(hash ? and(same, eq(flows.hash, hash)) : same)[0]
  }

  // Oldest first within a version; a row read without a hash gets it written once, into that column only.
  private select(where: SQL | undefined, order: SQL = asc(flows.version)): FlowVersion[] {
    return this.rows(where, order).map(row => this.toVersion(row))
  }

  private rows(where: SQL | undefined, order: SQL, limit?: number): Row[] {
    const query = this.db
      .select({ ...getTableColumns(flows), rowid: sql<number>`rowid` })
      .from(flows)
      .where(where)
      .orderBy(order, asc(flows.savedAt), sql`rowid`)

    return limit === undefined ? query.all() : query.limit(limit).all()
  }

  private toVersion(row: Row): FlowVersion {
    const result = Flow.safeParse(row.graph)
    const flow = result.success ? result.data : (row.graph as Flow)
    let hash = row.hash
    if (hash === null && result.success) {
      hash = flowHash(result.data)
      // OR IGNORE: if a hashed row already holds this (id, version, hash), this one keeps its null and is hashed on read.
      this.db.run(sql`UPDATE OR IGNORE ${flows} SET hash = ${hash} WHERE rowid = ${row.rowid} AND hash IS NULL`)
    }

    return { id: row.id, version: row.version, flow, hash, savedAt: row.savedAt, source: row.source, by: row.by, note: row.note, parentId: row.parentId, parentVersion: row.parentVersion, parentHash: row.parentHash, commit: row.commit }
  }
}

export const versionSummary = ({ version, hash, savedAt, source, by, note, parentId, parentVersion, parentHash, commit }: FlowVersion): FlowVersionSummary => ({ version, hash, savedAt, source, by, note, parentId, parentVersion, parentHash, commit })

// Parsed on the way out, which migrates it, so a version saved in an older format reads in today's; the row's graph is never rewritten.
// One that doesn't parse, such as one from a newer format, is returned as stored rather than lost from the history.
const parsed = (graph: unknown): Flow => {
  const result = Flow.safeParse(graph)

  return result.success ? result.data : (graph as Flow)
}
