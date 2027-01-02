import type { ReactNode } from "react"
import type { SubflowProgress } from "../lib/runOverlay.ts"
import { currentStep, type Step, type StepState } from "../lib/childRuns.ts"
import { formatDuration, useClock } from "../lib/duration.ts"
import { formatRoute } from "../lib/route.ts"
import { Live } from "../components/SubflowNote.tsx"
import { TypeChip } from "../components/TypeChip.tsx"

const PART: Record<StepState | "queued" | "succeeded" | "stopped", string> = {
  running: "bg-info", waiting: "bg-warning", finished: "bg-success", succeeded: "bg-success", failed: "bg-error", stopped: "bg-base-content/30", next: "bg-base-content/15", queued: "bg-base-content/15",
}

// Each log entry's mark, as the Process draws it.
const ICON: Record<string, { mark: string; className: string }> = {
  tool: { mark: "⚒︎", className: "text-info" },
  "tool-result": { mark: "↳", className: "opacity-50" },
  text: { mark: "✳︎", className: "text-info" },
  output: { mark: "›", className: "opacity-50" },
  stderr: { mark: "!", className: "text-warning" },
}

// Along the Node's bottom edge, inside it, so the Node keeps its size.
function Bar({ parts, label }: { parts: string[]; label: string }) {
  return (
    <div data-bar role="img" aria-label={label} className="pointer-events-none absolute right-7 bottom-2.5 left-7 flex h-1 gap-[3px]">
      {parts.map((p, i) => <span key={i} data-part={p} className={`h-full flex-1 rounded-xs ${PART[p as keyof typeof PART]}`} />)}
    </div>
  )
}

const LINE = "truncate font-mono text-[10.5px] leading-[14px] text-[#9a9aa6]"

// The running step on hover or focus: its type, name and place among the steps, a link to its Run, and its three newest lines.
function Peek({ step, steps, runId, now }: { step: Step; steps: Step[]; runId: string; now: number }) {
  const place = steps.filter(s => s.state !== "next").indexOf(step) + 1

  return (
    <div data-peek className="nodrag nopan absolute top-full left-0 z-20 hidden w-[27rem] pt-4 group-focus-within/live:block group-hover/live:block">
      <div className="rounded-box border border-base-300 bg-base-100 text-xs shadow-lg">
        <div className="flex items-center gap-2 border-b border-base-300 px-3 py-2">
          <TypeChip type={step.type} />
          <span className="font-semibold">{step.label}</span>
          <span className="opacity-60">step {place} of {steps.length}</span>
          <a className="link link-hover ml-auto font-semibold text-info" href={formatRoute({ page: "runs", runId })}>Open its Run ↗</a>
        </div>
        <ul className="py-1.5 font-mono">
          {step.recent.map((r, i) => {
            const icon = ICON[r.kind] ?? ICON.output!
            const newest = i === step.recent.length - 1

            return (
              <li key={i} data-peek-line className={`flex items-center gap-2 px-3 py-0.5 ${newest ? "text-base-content" : "opacity-80"}`}>
                <span className={icon.className} aria-hidden>{icon.mark}</span>
                <span className="truncate">{r.text}</span>
                {newest && <span className="ml-auto shrink-0 opacity-50" aria-hidden>{formatDuration(Math.max(0, now - Date.parse(r.at)))}</span>}
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

// A running subflow on a Run canvas: children gets its second line, the running step and time or "2 of 5", to draw in the Node's text;
// the bar, a part per step or per child Run, and the peek are drawn on the Node itself.
export function SubflowLive({ progress, children }: { progress: SubflowProgress; children(line: ReactNode): ReactNode }) {
  const now = useClock(true)
  if (progress.total > 1) {
    const parts = Array.from({ length: progress.total }, (_, i) => progress.children.find(c => c.index === i)?.status ?? "queued")
    const text = `${progress.done} of ${progress.total}`

    return <>{children(<span className={LINE}>{text}</span>)}<Bar parts={parts} label={text} /></>
  }
  const child = progress.children.find(c => c.status === "running")
  if (!child) return <>{children(null)}</>

  return <Live runId={child.runId} on render={(line, view, runId) => {
    const step = currentStep(view.steps)
    const name = step ? line?.path.join(" › ") ?? step.label : "starting"
    const time = step?.startedAt ? ` · ${formatDuration(Math.max(0, now - Date.parse(step.startedAt)))}` : ""

    return (
      // Focus reaches the line, and shows the peek as hovering the Node (its group/live) does; the ticking time is hidden from screen readers.
      <>
        {children(line?.waiting
          // A child waiting on a person says so, and links to its question, rather than ticking as if busy.
          ? <a className="nodrag nopan link link-hover truncate font-mono text-[10.5px] leading-[14px] text-warning" href={line.questionLink}>{line.path.join(" › ")} is waiting</a>
          : <span className={`${LINE} rounded outline-none focus-visible:ring-2 focus-visible:ring-base-content/40`} tabIndex={0}>{name}<span aria-hidden>{time}</span></span>)}
        <Bar parts={view.steps.map(s => s.state)} label={`${view.steps.filter(s => s.state === "finished").length} of ${view.steps.length} steps`} />
        {step && step.recent.length > 0 && <Peek step={step} steps={view.steps} runId={runId} now={now} />}
      </>
    )
  }} />
}
