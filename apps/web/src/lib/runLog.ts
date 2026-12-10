// The fields of the engine's Runs and events the Last run tab reads; the web does not import the engine.
export type RunSummary = {
  id: string
  flowId: string
  flowVersion: number
  status: string
  startedAt: string
  finishedAt?: string
}

export type NodeLogEntry =
  | { kind: "text"; text: string }
  | { kind: "tool"; tool: string; input: string }
  | { kind: "tool-result"; tool?: string; text: string; error?: boolean }
  | { kind: "output"; stream: "stdout" | "stderr"; text: string }

type Stamp = { runId: string; seq: number; at: string }

export type RunEventView = Stamp &
  (
    | { kind: "node.started"; nodeId: string }
    | { kind: "node.log"; nodeId: string; entry: NodeLogEntry }
    | { kind: "node.finished"; nodeId: string; costUsd: number }
    | { kind: "node.failed"; nodeId: string; reason: string; costUsd?: number }
    | { kind: "node.waiting"; nodeId: string; until: string }
    | { kind: string; nodeId?: string }
  )

export type RunDetail = RunSummary & { events: RunEventView[] }

export type NodeStatus = { kind: "running" } | { kind: "finished" } | { kind: "failed"; reason: string } | { kind: "waiting"; until: string }

// attempts counts every start, so the tab can say when earlier attempts are left out.
export type NodeLog = { status: NodeStatus; costUsd: number; attempts: number; entries: NodeLogEntry[] }

// A Flow's Runs, newest first: the tab falls back to an older one when the newest has not reached a node.
export function flowRuns(runs: RunSummary[], flowId: string): RunSummary[] {
  return runs.filter(r => r.flowId === flowId).sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0))
}

export function latestRun(runs: RunSummary[], flowId: string): RunSummary | undefined {
  return flowRuns(runs, flowId)[0]
}

// What the node did in each attempt, in order: one per node.started, so a node a loop sent back keeps every pass.
export function nodeAttempts(events: RunEventView[], nodeId: string): NodeLog[] {
  const logs: NodeLog[] = []
  for (const e of events) {
    if (e.nodeId !== nodeId) continue
    if (e.kind === "node.started") {
      logs.push({ status: { kind: "running" }, costUsd: 0, attempts: 0, entries: [] })
      continue
    }
    const log = logs.at(-1)
    if (!log) continue
    if (e.kind === "node.log") log.entries.push((e as Extract<RunEventView, { kind: "node.log" }>).entry)
    else if (e.kind === "node.finished") {
      log.status = { kind: "finished" }
      log.costUsd = (e as Extract<RunEventView, { kind: "node.finished" }>).costUsd
    } else if (e.kind === "node.failed") {
      const failed = e as Extract<RunEventView, { kind: "node.failed" }>
      log.status = { kind: "failed", reason: failed.reason }
      log.costUsd = failed.costUsd ?? 0
    } else if (e.kind === "node.waiting") log.status = { kind: "waiting", until: (e as Extract<RunEventView, { kind: "node.waiting" }>).until }
  }

  return logs.map(log => ({ ...log, attempts: logs.length }))
}

// The node's last attempt.
export function nodeLog(events: RunEventView[], nodeId: string): NodeLog | undefined {
  return nodeAttempts(events, nodeId).at(-1)
}
