import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const flows = sqliteTable("flows", {
  id: text("id").notNull(),
  version: integer("version").notNull(),
  graph: text("graph", { mode: "json" }).notNull(),
  savedAt: text("saved_at").notNull(),
})

export const runs = sqliteTable("runs", {
  id: text("id").primaryKey(),
  flowId: text("flow_id").notNull(),
  flowVersion: integer("flow_version").notNull(),
  status: text("status", { enum: ["running", "waiting", "succeeded", "failed", "stopped"] }).notNull(),
  startedAt: text("started_at").notNull(),
  finishedAt: text("finished_at"),
})

export const events = sqliteTable("events", {
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  runId: text("run_id").notNull(),
  kind: text("kind").notNull(),
  nodeId: text("node_id"),
  payload: text("payload", { mode: "json" }).notNull(),
  at: text("at").notNull(),
})
