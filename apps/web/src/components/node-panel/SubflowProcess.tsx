import { CircleCheck, CircleUser, CircleX, Loader, Minus } from "lucide-react"
import { useEffect, useState } from "react"
import { fetchAttempts, type Attempt, type AttemptLogEntry } from "../../lib/attempts.ts"
import { childRunsOf, currentStep, firstRunning, liveLine, quiet, type ChildRun, type Step, type StepState } from "../../lib/childRuns.ts"
import { useClock } from "../../lib/duration.ts"
import { formatRoute } from "../../lib/route.ts"
import { useAttemptLog } from "../../lib/useAttemptLog.ts"
import { useChildRun } from "../../lib/useChildRun.ts"
import { partsOf } from "../NodePanel.tsx"
import { duration } from "../LogRows.tsx"
import { TypeChip } from "../TypeChip.tsx"
import { ProcessPart } from "./ProcessPart.tsx"

const STEP_ICON: Record<StepState, { Icon: typeof Loader; className: string }> = {
  running: { Icon: Loader, className: "size-4 animate-spin text-info" },
  waiting: { Icon: CircleUser, className: "size-4 text-warning" },
  finished: { Icon: CircleCheck, className: "size-4 text-success" },
  failed: { Icon: CircleX, className: "size-4 text-error" },
  next: { Icon: Minus, className: "size-4 text-base-content/40" },
}
const CHILD_BADGE: Record<ChildRun["status"], string> = { running: "badge badge-info badge-xs", succeeded: "badge badge-success badge-xs", failed: "badge badge-error badge-xs", stopped: "badge badge-ghost badge-xs" }

// A subflow Node's Process: its child Runs, the picked one's steps, then the picked step's log drawn as that Node's own Process is.
export function SubflowProcess({ entries }: { entries: AttemptLogEntry[] }) {
  const children = childRunsOf(entries)
  const [picked, setPicked] = useState<number>()
  const opening = firstRunning(children) ?? children.find(c => c.status === "failed") ?? children.at(-1)
  const child = children.find(c => c.index === picked) ?? opening
  if (!child) return <p className="p-4 text-sm opacity-60">No child Run yet.</p>

  return (
    <div className="flex flex-col">
      {children.length > 1 && (
        <ul aria-label="Child Runs" className="divide-y divide-base-300 border-b border-base-300">
          {children.map(c => (
            <li key={c.index}>
              <button type="button" aria-pressed={c.index === child.index} className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs ${c.index === child.index ? "bg-base-200" : "hover:bg-base-200"}`} onClick={() => setPicked(c.index)}>
                <span className="font-mono opacity-70">item {c.index + 1} of {c.total}</span>
                <span className={CHILD_BADGE[c.status]}>{c.status}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <ChildProcess key={child.runId} child={child} />
    </div>
  )
}

function ChildProcess({ child }: { child: ChildRun }) {
  const view = useChildRun(child.runId, true)
  const current = currentStep(view.steps)
  // Unpicked, the panel follows the running step to the next; a step picked by hand holds until the running one is picked again.
  const [held, setHeld] = useState<string>()
  const step = view.steps.find(s => s.nodeId === held) ?? current ?? view.steps.findLast(s => s.state !== "next")
  const pick = (s: Step) => setHeld(s.nodeId === current?.nodeId ? undefined : s.nodeId)
  const now = useClock(view.status === "running" || view.status === "waiting")
  const line = liveLine(view.steps, undefined, child.runId)

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-base-300 px-3 py-2">
        <div role="group" aria-label="Steps" className="flex flex-wrap items-center gap-1">
          {view.steps.map((s, i) => {
            const { Icon, className } = STEP_ICON[s.state]
            const took = s.durationMs ?? (s.startedAt && (s.state === "running" || s.state === "waiting") ? now - Date.parse(s.startedAt) : undefined)
            const on = s.nodeId === step?.nodeId

            return (
              <span key={s.nodeId} className="flex items-center gap-1">
                {i > 0 && <span aria-hidden className="h-px w-4 bg-base-300" />}
                <button
                  type="button" aria-pressed={on} disabled={s.state === "next"}
                  aria-label={`${s.label}, ${s.state}${took !== undefined ? `, ${duration(took)}` : ""}${s.visits > 1 ? `, ran ${s.visits} times` : ""}`}
                  className={`btn btn-xs gap-1 ${on ? "btn-active border-base-content/30" : "btn-ghost"} ${s.state === "next" ? "opacity-60" : ""}`}
                  onClick={() => pick(s)}
                >
                  <Icon className={className} aria-hidden />
                  <TypeChip type={s.type} />
                  <span>{s.label}</span>
                  {took !== undefined && <span className="font-mono opacity-60">{duration(took)}</span>}
                  {s.visits > 1 && <span className="font-mono text-warning">×{s.visits}</span>}
                </button>
              </span>
            )
          })}
        </div>
        {line?.waiting && line.questionLink && <a className="link text-xs text-warning" href={line.questionLink}>{line.path.join(" › ")} is waiting on you</a>}
        <a className="btn btn-sm ml-auto" href={formatRoute({ page: "runs", runId: child.runId })}>Open its Run ↗</a>
      </div>
      {step && step.state !== "next" ? <StepLog runId={child.runId} step={step} version={view.events.filter(e => e.nodeId === step.nodeId).length} now={now} /> : <p className="p-4 text-sm opacity-60">Starting…</p>}
    </>
  )
}

function StepLog({ runId, step, version, now }: { runId: string; step: Step; version: number; now: number }) {
  const [attempts, setAttempts] = useState<Attempt[]>()
  useEffect(() => {
    let gone = false
    fetchAttempts(runId, step.nodeId).then(a => !gone && setAttempts(a), () => {})
    return () => { gone = true }
  }, [runId, step.nodeId, version])
  const attempt = attempts?.at(-1)
  const following = step.state === "running" || step.state === "waiting"
  const log = useAttemptLog(runId, step.nodeId, attempt, following)
  const silent = quiet(step, now)
  if (!attempt) return <p className="p-4 text-sm opacity-50">Loading…</p>

  return (
    <>
      {silent && <p className="px-3 py-1 font-mono text-xs text-warning">{silent}</p>}
      <ProcessPart key={`${step.nodeId}:${attempt.attempt}`} nodeId={step.nodeId} attempt={attempt} entries={log.entries} hasMore={log.hasMore} onLoadMore={log.loadMore} error={log.error} onRetry={log.retry} following={following} parts={partsOf(step.type)} />
    </>
  )
}
