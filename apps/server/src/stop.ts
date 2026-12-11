import { randomUUID } from "node:crypto"
import { RunLeases, RunStops, type Db, type SqliteEventLog } from "@fl0/db"
import type { RunStatus } from "@fl0/engine"

// What fl0 stop did: asked the process driving the run, recorded it stopped itself, or refused.
export type Stopped =
  | { kind: "asked"; owner: string }
  | { kind: "recorded" }
  | { kind: "finished"; status: RunStatus }
  | { kind: "unknown" }

// Asks the live holder of the run's lease to stop it through fl0.db (ADR 0006), or, with nobody driving it, records it stopped here.
export function stopRun(db: Db, log: SqliteEventLog, runId: string, by: string): Stopped {
  const run = log.runs().find(r => r.id === runId)
  if (!run) return { kind: "unknown" }
  if (run.status !== "running" && run.status !== "waiting") return { kind: "finished", status: run.status }

  const leases = new RunLeases(db, `stop:${process.pid}:${randomUUID().slice(0, 8)}`)
  if (!leases.acquire(runId)) {
    new RunStops(db).request(runId, by)

    return { kind: "asked", owner: leases.holder(runId) ?? "its owner" }
  }
  log.append({ kind: "run.finished", runId, status: "stopped", reason: `stopped by ${by}` })
  leases.release(runId)

  return { kind: "recorded" }
}
