import { useEffect, useState } from "react"
import { api } from "./api.ts"
import { HISTORY_RUNS, OUTCOMES, finishedRuns, runPoint, type RunPoint } from "./runHistory.ts"
import type { RunEventView } from "./runLog.ts"

export type RunHistory =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "none" }
  | { state: "ready"; points: RunPoint[] }

// A finished Run's events never change, so they are read once and reopening the chart costs one request.
const events = new Map<string, RunEventView[]>()

// For tests, which must not see each other's Runs.
export const forgetRunHistory = () => events.clear()

async function eventsOf(runId: string): Promise<RunEventView[]> {
  const known = events.get(runId)
  if (known) return known

  const read = (await api.run(runId)).events
  events.set(runId, read)

  return read
}

// The Flow's finished Runs as chart points, read afresh each time the chart is opened.
export function useRunHistory(flowId: string): RunHistory {
  const [history, setHistory] = useState<RunHistory>({ state: "loading" })

  useEffect(() => {
    let live = true
    setHistory({ state: "loading" })
    void (async (): Promise<RunHistory> => {
      // Only the ended Runs the chart holds are read, however long the Flow's history.
      const runs = finishedRuns((await api.runs({ flow: flowId, status: OUTCOMES, limit: HISTORY_RUNS })).items, flowId)
      if (!runs.length) return { state: "none" }

      return { state: "ready", points: await Promise.all(runs.map(async run => runPoint(run, await eventsOf(run.id)))) }
    })()
      .catch((err: unknown): RunHistory => ({ state: "error", message: err instanceof Error ? err.message : String(err) }))
      .then(next => live && setHistory(next))

    return () => { live = false }
  }, [flowId])

  return history
}
