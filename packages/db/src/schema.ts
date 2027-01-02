import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

export const flows = sqliteTable("flows", {
  id: text("id").notNull(),
  version: integer("version").notNull(),
  graph: text("graph", { mode: "json" }).notNull(),
  savedAt: text("saved_at").notNull(),
  hash: text("hash"),
  source: text("source", { enum: ["canvas", "file", "git", "restore", "run"] }),
  by: text("by"),
  note: text("note"),
  // Set when the version was copied from another Flow; parentVersion and parentHash then name that Flow's version.
  parentId: text("parent_id"),
  parentVersion: integer("parent_version"),
  parentHash: text("parent_hash"),
  commit: text("commit"),
}, t => [uniqueIndex("flows_id_version_hash").on(t.id, t.version, t.hash)])

// The graph a run started on, kept for Runs from before run.started named its graph by hash.
export const runFlows = sqliteTable("run_flows", {
  runId: text("run_id").primaryKey(),
  graph: text("graph", { mode: "json" }).notNull(),
})

// One row per Run, kept by SqliteEventLog.append in the event's transaction so the Runs list is one query; rebuilt from events at will (ADR 0020).
export const runs = sqliteTable("runs", {
  id: text("id").primaryKey(),
  startedSeq: integer("started_seq").notNull(),
  flowId: text("flow_id").notNull(),
  flowVersion: integer("flow_version").notNull(),
  flowHash: text("flow_hash"),
  subject: text("subject"),
  parent: text("parent", { mode: "json" }),
  status: text("status").notNull(),
  startedAt: text("started_at").notNull(),
  finishedAt: text("finished_at"),
  // When a Run that waits for a time, not a person, goes on by itself (ADR 0036); null for any other.
  pausedUntil: text("paused_until"),
  reason: text("reason"),
  overspentUsd: real("overspent_usd"),
  // Null until the Run's first node.finished, node.failed or node.retrying, as the list then shows no cost.
  costUsd: real("cost_usd"),
  // What RunState counts against the budget, run.started's carried cost too, and the budget the latest run.limits set.
  spentUsd: real("spent_usd").notNull().default(0),
  budgetUsd: real("budget_usd"),
  // Time spent waiting on a person, and since when (epoch ms) while it still is, so a Run's time can leave it out.
  waitingMs: integer("waiting_ms").notNull().default(0),
  waitingSince: integer("waiting_since"),
  // Whether the Run took a *-fail loop edge at least once.
  reworked: integer("reworked", { mode: "boolean" }).notNull().default(false),
  // Token sums from node.finished usage; null until a node records any.
  tokensInput: integer("tokens_input"),
  tokensOutput: integer("tokens_output"),
  tokensCacheRead: integer("tokens_cache_read"),
  tokensCacheWrite: integer("tokens_cache_write"),
// The canvas asks for the Runs still going wherever they sit in the history, so status has an index of its own.
}, t => [
  index("runs_started_seq").on(t.startedSeq),
  index("runs_flow_started_seq").on(t.flowId, t.startedSeq),
  index("runs_started_at").on(t.startedAt),
  index("runs_flow_started_at").on(t.flowId, t.startedAt),
  index("runs_status_started_seq").on(t.status, t.startedSeq),
])

// Each node's cost, time and failures within one Run, kept beside runs so Flow stats never read events.
export const runNodes = sqliteTable("run_nodes", {
  runId: text("run_id").notNull(),
  nodeId: text("node_id").notNull(),
  costUsd: real("cost_usd").notNull().default(0),
  timeMs: integer("time_ms").notNull().default(0),
  failures: integer("failures").notNull().default(0),
  // When the attempt under way started (epoch ms), null between attempts.
  startedAt: integer("started_at"),
}, t => [primaryKey({ columns: [t.runId, t.nodeId] })])

// The last event seq the runs table has taken in, one row; events past it were appended by code that doesn't keep runs, and are replayed.
export const runsSeen = sqliteTable("runs_seen", {
  id: integer("id").primaryKey(),
  seq: integer("seq").notNull(),
})

export const events = sqliteTable("events", {
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  runId: text("run_id").notNull(),
  kind: text("kind").notNull(),
  nodeId: text("node_id"),
  payload: text("payload", { mode: "json" }).notNull(),
  at: text("at").notNull(),
// The Runs list finds events by kind, and a Run reads its own in order; without these each is a scan of every event.
}, t => [index("events_kind").on(t.kind), index("events_run_seq").on(t.runId, t.seq)])

// Which process looks after a waiting run (ADR 0006): it answers, times out and resumes it until expires_at, in ms.
export const runLeases = sqliteTable("run_leases", {
  runId: text("run_id").primaryKey(),
  owner: text("owner").notNull(),
  expiresAt: integer("expires_at").notNull(),
})

// Answers given in one process for a run another holds the lease on; the holder takes and applies them.
export const runAnswers = sqliteTable("run_answers", {
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  runId: text("run_id").notNull(),
  nodeId: text("node_id").notNull(),
  answer: text("answer").notNull(),
  at: text("at").notNull(),
  takenAt: text("taken_at"),
  // The seq of the node.waiting the answer was given for, so the owner refuses it once the Node waits again; none on rows from before.
  wait: integer("wait"),
})

// Requests to stop a run (ADR 0006): fl0 stop records one, the run's lease holder takes it and stops the run.
export const runStops = sqliteTable("run_stops", {
  runId: text("run_id").primaryKey(),
  by: text("by").notNull(),
  at: text("at").notNull(),
  takenAt: text("taken_at"),
})

// Changes to a running Run's limits asked by fl0 limit, a row each so two asked before a tick are both applied, in order (ADR 0006).
export const runChanges = sqliteTable("run_changes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  runId: text("run_id").notNull(),
  budgetUsd: real("budget_usd"),
  nodes: text("nodes", { mode: "json" }),
  by: text("by").notNull(),
  at: text("at").notNull(),
  takenAt: text("taken_at"),
})

// What each watched trigger has already fired for, so a restart fires only for what arrived while nothing watched.
// The row with an empty key marks the trigger's baseline as taken, even when it saw nothing.
export const triggerSeen = sqliteTable("trigger_seen", {
  scope: text("scope").notNull(),
  key: text("key").notNull(),
  seenAt: text("seen_at").notNull(),
}, table => [primaryKey({ columns: [table.scope, table.key] })])

// The folder whose fl0 this database is: one row, set by the first opener that names its folder.
export const instance = sqliteTable("instance", {
  id: integer("id").primaryKey(),
  folder: text("folder").notNull(),
  createdAt: text("created_at").notNull(),
})

// What the watcher did that belongs to no Run, for the Logs page: starting, polling, a Run that could not start, a skipped ticket.
// reason is a stable key such as blocked:PROJ-48, so a skip is kept once per Flow, ticket and reason, not once per poll.
export const watcherLines = sqliteTable("watcher_lines", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  at: integer("at").notNull(),
  level: text("level", { enum: ["info", "warn", "error"] }).notNull(),
  kind: text("kind").notNull(),
  flowId: text("flow_id"),
  trigger: text("trigger"),
  ticket: text("ticket"),
  runId: text("run_id"),
  reason: text("reason"),
  message: text("message").notNull(),
}, t => [index("watcher_lines_at").on(t.at), uniqueIndex("watcher_lines_once").on(t.flowId, t.trigger, t.ticket, t.reason)])

// Each Flow's on/off switch, kept in the folder's fl0 rather than the Flow file so pausing needs no review (ADR 0023).
export const flowSwitches = sqliteTable("flow_switches", {
  flowId: text("flow_id").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  by: text("by").notNull(),
  at: text("at").notNull(),
  // The failed Runs in a row that switched it off, when fl0 did (ADR 0034).
  runIds: text("run_ids", { mode: "json" }).$type<string[]>(),
})

// A failed Run someone took out of Needs you; it holds only while the Run still ends as it did then, so a retry that fails again brings it back.
export const runDismissals = sqliteTable("run_dismissals", {
  runId: text("run_id").primaryKey(),
  finishedAt: text("finished_at").notNull(),
  by: text("by").notNull(),
  at: text("at").notNull(),
})
