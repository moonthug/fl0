import { and, desc, eq } from "drizzle-orm"
import { Flow } from "@fl0/graph"
import type { Db } from "./client.ts"
import { flows, runFlows } from "./schema.ts"

export type FlowSource = "canvas" | "file" | "git" | "restore" | "run"

// Where a version came from; the rest of the history row is filled from the Flow itself.
export type VersionOrigin = { source: FlowSource; by?: string; note?: string; parentVersion?: number }

export type FlowVersion = {
  id: string
  version: number
  flow: Flow
  savedAt: string
  source: FlowSource | null
  by: string | null
  note: string | null
  parentVersion: number | null
}

// A version as the history lists it, without its graph.
export type FlowVersionSummary = Omit<FlowVersion, "id" | "flow">

// Every saved version of every Flow; the file in flows/ is the live one, these rows are its history.
export class FlowVersions {
  constructor(private readonly db: Db) {}

  // A canvas save; a version a run recorded first keeps that graph, as runs waiting on it resume on it.
  record(flow: Flow, origin: VersionOrigin): FlowVersion {
    const row = {
      id: flow.id,
      version: flow.version,
      graph: flow,
      savedAt: new Date().toISOString(),
      source: origin.source,
      by: origin.by ?? null,
      note: origin.note ?? null,
      parentVersion: origin.parentVersion ?? null,
    }
    this.db.insert(flows).values(row).onConflictDoNothing().run()
    const { graph: _, ...version } = row

    return { ...version, flow }
  }

  // Records the version unless the history has it, and returns what the history holds: the unique index settles two processes racing.
  recordOnce(flow: Flow, origin: VersionOrigin): FlowVersion {
    this.record(flow, origin)

    return this.get(flow.id, flow.version)!
  }

  // Keeps a run's own graph, for a run started on a graph the history doesn't hold under that version.
  pinRun(runId: string, flow: Flow): void {
    this.db.insert(runFlows).values({ runId, graph: flow }).onConflictDoNothing().run()
  }

  forRun(runId: string): Flow | undefined {
    const row = this.db.select().from(runFlows).where(eq(runFlows.runId, runId)).get()

    return row && parsed(row.graph)
  }

  list(id: string): FlowVersion[] {
    return this.db.select().from(flows).where(eq(flows.id, id)).orderBy(desc(flows.version)).all().map(toVersion)
  }

  get(id: string, version: number): FlowVersion | undefined {
    const row = this.db.select().from(flows).where(and(eq(flows.id, id), eq(flows.version, version))).get()

    return row && toVersion(row)
  }
}

export const versionSummary = ({ version, savedAt, source, by, note, parentVersion }: FlowVersion): FlowVersionSummary => ({ version, savedAt, source, by, note, parentVersion })

// Parsed on the way out, which migrates it, so a version saved in an older format reads in today's; the row is never rewritten.
// One that doesn't parse, such as one from a newer format, is returned as stored rather than lost from the history.
const parsed = (graph: unknown): Flow => {
  const result = Flow.safeParse(graph)

  return result.success ? result.data : (graph as Flow)
}

const toVersion = (row: typeof flows.$inferSelect): FlowVersion => ({
  id: row.id,
  version: row.version,
  flow: parsed(row.graph),
  savedAt: row.savedAt,
  source: row.source,
  by: row.by,
  note: row.note,
  parentVersion: row.parentVersion,
})
