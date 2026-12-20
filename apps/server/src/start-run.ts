import type { FlowVersions } from "@fl0/db"
import type { Engine } from "@fl0/engine"
import type { Flow } from "@fl0/graph"

// As the history stores it, so a key left undefined doesn't read as a difference.
const stored = (flow: Flow) => JSON.stringify(JSON.parse(JSON.stringify(flow)))

// Starts a run and records the Flow it runs, so a later fl0 can resume it once the file has moved on.
// A file edited without raising its version leaves another graph in the history: the run then keeps its own.
export function startRun(engine: Engine, versions: FlowVersions, flow: Flow, trigger: unknown): string {
  const recorded = versions.recordOnce(flow, { source: "run" }).flow
  const runId = engine.start(flow, trigger)
  if (stored(recorded) !== stored(flow)) versions.pinRun(runId, flow)

  return runId
}
