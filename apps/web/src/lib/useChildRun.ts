import { useEffect, useMemo, useState } from "react"
import type { Flow } from "@fl0/graph"
import { api } from "./api.ts"
import { childRunsOf, childSteps, currentStep, type Step } from "./childRuns.ts"
import type { RunEventView } from "./runLog.ts"
import { useRun } from "./useRun.ts"

// A child Run's Flow never changes, so each is read once.
const flows = new Map<string, Promise<Flow | undefined>>()
const flowOf = (runId: string) => {
  if (!flows.has(runId)) flows.set(runId, Promise.resolve().then(() => api.runFlow(runId)).then(r => r.flow, () => { flows.delete(runId); return undefined }))
  return flows.get(runId)!
}

export type ChildRunView = { events: RunEventView[]; status: string; steps: Step[]; flow?: Flow; replayed: boolean }

// One child Run, followed over its own socket only while on: the server masks its Events there as in the child's own view.
// A finished Run's socket replays it and closes, so nothing stays connected afterwards.
export function useChildRun(runId: string | undefined, on: boolean): ChildRunView {
  const followed = on && runId !== undefined
  const { events, overlay, replayed } = useRun(runId ?? "", followed)
  const [flow, setFlow] = useState<{ runId: string; flow?: Flow }>()
  useEffect(() => {
    if (!followed) return
    let gone = false
    void flowOf(runId).then(f => !gone && setFlow({ runId, flow: f }))
    return () => { gone = true }
  }, [runId, followed])
  const shownFlow = flow && flow.runId === runId ? flow.flow : undefined
  const steps = useMemo(() => childSteps(events, shownFlow), [events, shownFlow])

  return { events, status: overlay.status, steps, flow: shownFlow, replayed }
}

// The child Run of a running Subflow step, for following a Subflow inside a Subflow.
export function innerChild(view: ChildRunView): string | undefined {
  const step = currentStep(view.steps)
  if (step?.type !== "subflow" || step.state !== "running") return undefined
  const entries = view.events.flatMap(e => (e.kind === "node.log" && e.nodeId === step.nodeId ? [(e as Extract<RunEventView, { kind: "node.log" }>).entry] : []))

  return childRunsOf(entries).find(c => c.status === "running")?.runId
}
