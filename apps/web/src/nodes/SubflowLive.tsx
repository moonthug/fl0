import type { SubflowProgress } from "../lib/runOverlay.ts"
import { currentStep, type StepState } from "../lib/childRuns.ts"
import { formatDuration, useClock } from "../lib/duration.ts"
import { Live } from "../components/SubflowNote.tsx"

const PART: Record<StepState | "queued" | "succeeded" | "stopped", string> = {
  running: "bg-info", waiting: "bg-warning", finished: "bg-success", succeeded: "bg-success", failed: "bg-error", stopped: "bg-base-content/30", next: "bg-base-content/15", queued: "bg-base-content/15",
}

function Bar({ parts, label }: { parts: string[]; label: string }) {
  return (
    <span role="img" aria-label={label} className="flex h-1 w-12 shrink-0 gap-px">
      {parts.map((p, i) => <span key={i} className={`h-full flex-1 rounded-xs ${PART[p as keyof typeof PART]}`} />)}
    </span>
  )
}

// A running subflow's second line on a Run canvas: its running step and time with a part per step, or "2 of 5" with a part per child Run.
export function SubflowLive({ progress }: { progress: SubflowProgress }) {
  const now = useClock(true)
  if (progress.total > 1) {
    const parts = Array.from({ length: progress.total }, (_, i) => progress.children.find(c => c.index === i)?.status ?? "queued")
    const text = `${progress.done} of ${progress.total}`

    return <span className="flex min-w-0 items-center gap-1.5"><span className="truncate font-mono text-[10.5px] leading-[14px] text-[#9a9aa6]">{text}</span><Bar parts={parts} label={text} /></span>
  }
  const child = progress.children.find(c => c.status === "running")
  if (!child) return null

  return <Live runId={child.runId} on render={(line, view) => {
    const step = currentStep(view.steps)
    const name = step ? line?.path.join(" › ") ?? step.label : "starting"
    const time = step?.startedAt ? ` · ${formatDuration(Math.max(0, now - Date.parse(step.startedAt)))}` : ""
    const lines = step?.lines.slice(-3) ?? []

    return (
      // Read as text with the ticking time hidden; focus shows the newest lines as hover does.
      <span className="group/live relative flex min-w-0 items-center gap-1.5" tabIndex={0}>
        <span className="truncate font-mono text-[10.5px] leading-[14px] text-[#9a9aa6]">{name}<span aria-hidden>{time}</span></span>
        <Bar parts={view.steps.map(s => s.state)} label={`${view.steps.filter(s => s.state === "finished").length} of ${view.steps.length} steps`} />
        {lines.length > 0 && (
          <span data-newest-lines className="pointer-events-none absolute top-full left-0 z-20 mt-1 hidden w-72 flex-col rounded-box border border-base-300 bg-base-100 p-2 font-mono text-[10.5px] shadow group-hover/live:flex group-focus/live:flex">
            {lines.map((l, i) => <span key={i} className="truncate">{l}</span>)}
          </span>
        )}
      </span>
    )
  }} />
}
