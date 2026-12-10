import type { FlowVersions, SqliteEventLog } from "@fl0/db"
import { NotWaitingError, type Engine, type RunOutcome } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import type { FlowFolder } from "./flows.ts"

// Finds the Flow a run started on: its recorded version, or the file when that is still the same version.
export type FlowLoader = (flowId: string, version: number) => Promise<Flow | undefined>

export function flowLoader(versions: FlowVersions, flows: FlowFolder): FlowLoader {
  return async (flowId, version) => {
    const recorded = versions.get(flowId, version)?.flow
    if (recorded) return recorded
    const entry = await flows.get(flowId)

    return entry?.ok && entry.flow.version === version ? entry.flow : undefined
  }
}

export type HumanWaitsDeps = { engine: Engine; log: SqliteEventLog; load: FlowLoader; now?: () => number }

// setTimeout overflows past about 24.8 days, so a longer wait re-arms on the way.
const MAX_DELAY = 2 ** 31 - 1

// Runs waiting on people: a timer per waiting node calls engine.timeout, and resume() finds them again after a restart.
export class HumanWaits {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly now: () => number

  constructor(private readonly deps: HumanWaitsDeps) {
    this.now = deps.now ?? Date.now
  }

  // Follows a run the engine is driving: arms timers when it waits, and finishes it in the log if the engine throws.
  track(runId: string, outcome: Promise<RunOutcome | undefined>): Promise<void> {
    return outcome.then(
      () => this.arm(runId),
      err => {
        // Someone else answered first, so this answer is simply too late.
        if (err instanceof NotWaitingError) return
        console.error(`run ${runId} failed:`, err)
        // Finish it in the log, so it isn't listed as running and its sockets close.
        if (!this.deps.log.read(runId).some(e => e.kind === "run.finished")) {
          this.deps.log.append({ kind: "run.finished", runId, status: "failed", reason: (err as Error).message })
        }
      },
    )
  }

  // Whether nodeId waits in runId, giving the engine the run's Flow first if this process didn't start it.
  // A run another process is still driving isn't this server's to answer: both would run its nodes.
  async isWaiting(runId: string, nodeId: string): Promise<boolean> {
    const run = this.deps.log.runs().find(r => r.id === runId)
    if (run?.status !== "waiting" && !this.deps.engine.knows(runId)) return false
    if (!(await this.adopt(runId))) return false

    return this.deps.engine.waiting(runId).some(w => w.nodeId === nodeId)
  }

  answer(runId: string, nodeId: string, answer: string): Promise<void> {
    this.clear(runId, nodeId)

    return this.track(runId, this.deps.engine.answer(runId, nodeId, answer))
  }

  // Re-arms every run left waiting; a deadline already past times out at once.
  // A running run is armed only if this engine drives it: another process may still be working on it, and both would run its nodes.
  async resume(): Promise<void> {
    for (const run of this.deps.log.runs()) {
      const mine = run.status === "running" && this.deps.engine.knows(run.id)
      if (run.status !== "waiting" && !mine) continue
      if (await this.adopt(run.id)) this.arm(run.id)
    }
  }

  close() {
    this.timers.forEach(clearTimeout)
    this.timers.clear()
  }

  private async adopt(runId: string): Promise<boolean> {
    const run = this.deps.log.runs().find(r => r.id === runId)
    if (!run) return false
    if (this.deps.engine.knows(runId)) return true

    const flow = await this.deps.load(run.flowId, run.flowVersion)
    if (!flow) {
      console.error(`run ${runId} waits, but ${run.flowId} v${run.flowVersion} can't be found`)

      return false
    }
    this.deps.engine.adopt(flow, runId)

    return true
  }

  private arm(runId: string) {
    for (const { nodeId, until } of this.deps.engine.waiting(runId)) {
      const key = `${runId}/${nodeId}`
      if (this.timers.has(key)) continue

      const delay = Math.max(0, Date.parse(until) - this.now())
      this.timers.set(key, setTimeout(() => {
        this.timers.delete(key)
        if (delay > MAX_DELAY) return this.arm(runId)
        void this.track(runId, this.deps.engine.timeout(runId, nodeId))
      }, Math.min(delay, MAX_DELAY)))
    }
  }

  private clear(runId: string, nodeId: string) {
    const key = `${runId}/${nodeId}`
    clearTimeout(this.timers.get(key))
    this.timers.delete(key)
  }
}
