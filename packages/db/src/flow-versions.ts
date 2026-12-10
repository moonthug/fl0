import { and, desc, eq } from "drizzle-orm"
import type { Flow } from "@fl0/graph"
import type { Db } from "./client.ts"
import { flows } from "./schema.ts"

export type FlowVersion = { id: string; version: number; flow: Flow; savedAt: string }

// Every saved version of every Flow; the file in flows/ is the live one, these rows are its history.
export class FlowVersions {
  constructor(private readonly db: Db) {}

  record(flow: Flow): FlowVersion {
    const savedAt = new Date().toISOString()
    this.db.insert(flows).values({ id: flow.id, version: flow.version, graph: flow, savedAt }).run()

    return { id: flow.id, version: flow.version, flow, savedAt }
  }

  list(id: string): FlowVersion[] {
    return this.db.select().from(flows).where(eq(flows.id, id)).orderBy(desc(flows.version)).all().map(toVersion)
  }

  get(id: string, version: number): FlowVersion | undefined {
    const row = this.db.select().from(flows).where(and(eq(flows.id, id), eq(flows.version, version))).get()

    return row && toVersion(row)
  }
}

const toVersion = (row: typeof flows.$inferSelect): FlowVersion =>
  ({ id: row.id, version: row.version, flow: row.graph as Flow, savedAt: row.savedAt })
