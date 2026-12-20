import type { FlowVersions } from "@fl0/db"
import type { Engine } from "@fl0/engine"
import type { Flow } from "@fl0/graph"

// Starts a run on a graph the history holds, and names that graph by hash in run.started, so a later fl0 resumes it on it however the file has moved on (ADR 0018).
export function startRun(engine: Engine, versions: FlowVersions, flow: Flow, trigger: unknown): string {
  const seen = versions.see(flow, { source: "run" })

  return engine.start(flow, trigger, undefined, seen.hash ?? undefined)
}
