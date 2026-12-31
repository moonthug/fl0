import type { FlowVersions } from "@fl0/db"
import type { Engine, EventLog } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import type { FolderLimits } from "./config/config.ts"
import { limitsFor } from "./config/limits-problems.ts"

// fl0.yaml's limits and the log a Run's first run.limits event goes to.
export type FolderLimitsAt = { log: EventLog; limits: FolderLimits }

// Starts a run on a graph the history holds, and names that graph by hash in run.started, so a later fl0 resumes it on it however the file has moved on (ADR 0018).
// whileOff marks a Run started by hand while its Flow is switched off (ADR 0023); noCache, one whose `cache: "tree"` Nodes reuse nothing.
export function startRun(engine: Engine, versions: FlowVersions, flow: Flow, trigger: unknown, folder?: FolderLimitsAt, whileOff?: boolean, noCache?: boolean): string {
  const seen = versions.see(flow, { source: "run" })
  const runId = engine.start(flow, trigger, { flowHash: seen.hash ?? undefined, whileOff, noCache })
  // Logged before anything reads the Run, so limits given at the start go on top of it field by field.
  const limits = folder && limitsFor(flow, folder.limits[flow.id])
  if (limits) folder.log.append({ kind: "run.limits", runId, ...limits, by: "fl0.yaml" })

  return runId
}
