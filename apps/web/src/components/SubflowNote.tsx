import type { ReactNode } from "react"
import { childSummary, currentStep, failedStep, firstRunning, liveLine, quiet, type ChildRun, type LiveLine } from "../lib/childRuns.ts"
import { formatDuration, useClock } from "../lib/duration.ts"
import { innerChild, useChildRun, type ChildRunView } from "../lib/useChildRun.ts"
import { TypeChip } from "./TypeChip.tsx"

// A child Run's live line, following a running Subflow step's own child down to the Node doing the work; inner children mount only while needed.
// render is also given the innermost Run and its id, for what belongs to the Node doing the work.
// ended: the child has finished, so it is read once rather than followed.
export function Live({ runId, on, ended = false, render }: { runId: string; on: boolean; ended?: boolean; render(line: LiveLine | undefined, view: ChildRunView, runId: string): ReactNode }) {
  const view = useChildRun(runId, on, ended)
  const inner = innerChild(view)
  if (inner) return <Live runId={inner} on={on} render={(line, innerView, innerId) => render(liveLine(view.steps, line, runId), innerView, innerId)} />

  return <>{render(liveLine(view.steps, undefined, runId), view, runId)}</>
}

// The Note of a subflow Node's row: what its child Run is doing now, or the step that failed it; nothing once it succeeded.
// on: something on screen needs a finished child, such as its row being open; a running child is followed while the parent Run is live.
export function SubflowNote({ children, live, on, fallback }: { children: ChildRun[]; live: boolean; on: boolean; fallback?: ReactNode }) {
  const summary = childSummary(children)
  if (summary && live && children.some(c => c.status === "running")) return <span className="truncate font-mono text-xs" title={summary}>{summary}</span>
  // A child that succeeded leaves the Note empty, as other Nodes do.
  if (children.every(c => c.status === "succeeded")) return null
  const child = firstRunning(children) ?? children.find(c => c.status === "failed")
  if (!child || (summary && child.status !== "running")) return <>{fallback}</>
  // A failed child is read whether or not the parent is live, so the Note names the step that failed the same before and after a reload.
  const follow = child.status === "failed" || (live && child.status === "running") || on
  if (!follow) return <>{fallback}</>

  return <Live runId={child.runId} on={follow} ended={child.status !== "running"} render={(line, view) => <ChildNote line={line} view={view} fallback={fallback} />} />
}

function ChildNote({ line, view, fallback }: { line?: LiveLine; view: ChildRunView; fallback?: ReactNode }) {
  const running = view.status === "running" || view.status === "waiting"
  const now = useClock(running)
  if (!running) {
    const failed = failedStep(view.steps)
    if (!failed) return view.status === "succeeded" ? null : <>{fallback}</>

    return (
      <span className="flex min-w-0 items-center gap-2 text-error" title={`${failed.label} failed${failed.reason ? `: ${failed.reason}` : ""}`}>
        <TypeChip type={failed.type} />
        <span className="shrink-0 font-medium">{failed.label}</span>
        {failed.reason && <span className="truncate font-mono text-xs">{failed.reason}</span>}
      </span>
    )
  }
  if (!line) return <>{fallback}</>
  const path = line.path.join(" › ")
  if (line.waiting) return <a className="link truncate text-warning" href={line.questionLink}>{path} is waiting on you</a>
  const step = currentStep(view.steps)
  const silent = step && quiet(step, now)

  // The clock's words for a screen reader: a line under half a minute old is recent, and an older one is the quiet text.
  const heard = silent ?? (line.at ? "less than a minute ago" : undefined)

  // Read as text, with only the ticking clock hidden, so a screen reader isn't told of each tick; nothing here is a live region.
  return (
    <span data-live-line className="flex min-w-0 flex-1 items-center gap-2" title={line.line ?? path}>
      {step && <TypeChip type={step.type} />}
      <span className="shrink-0 font-medium text-base-content">{path}<span className="sr-only"> is running{line.line ? ":" : ""}</span></span>
      {/* A quiet step's message takes its last line's room, which hovering still shows. */}
      {line.line && <span className={silent ? "sr-only" : "truncate font-mono text-xs"}>{line.line}</span>}
      {heard && <span className="sr-only">{`, ${heard}`}</span>}
      <span className={`font-mono text-xs ${silent ? "truncate text-warning" : "ml-auto shrink-0 opacity-60"}`} title={silent} aria-hidden>
        {silent ?? (line.at ? formatDuration(Math.max(0, now - Date.parse(line.at))) : "")}
      </span>
    </span>
  )
}

// A running child Run's Node at work, such as "Fix lint › Build", for the Runs list's line where a finished round shows its outcome.
export function RunningNode({ runId, fallback, className = "" }: { runId: string; fallback: string; className?: string }) {
  return <Live runId={runId} on render={line => {
    const text = line ? (line.waiting ? `${line.path.join(" › ")} is waiting` : line.path.join(" › ")) : fallback
    return <span className={`${className} ${line?.waiting ? "text-warning" : ""}`} title={text}>{text}</span>
  }} />
}
