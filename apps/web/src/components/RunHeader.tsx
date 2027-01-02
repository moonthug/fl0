import { Clock3, CornerLeftUp, Workflow } from "lucide-react"
import type { LimitsInForce } from "../lib/api.ts"
import { formatDuration, useClock } from "../lib/duration.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { clockTime, roundOf, shortId } from "../lib/runList.ts"
import { isLive, runDurationMs, type RunOverlay } from "../lib/runOverlay.ts"
import { usd } from "../lib/useLimits.ts"
import { STATUS_BADGE } from "./LogRows.tsx"
import { RetryButton } from "./RetryButton.tsx"
import { RunLimitControl } from "./RunLimitForm.tsx"
import { SpendMeter } from "./SpendMeter.tsx"
import { StopRunButton } from "./StopRunButton.tsx"

// Full class strings, so Tailwind sees them whole.
const DOT: Record<string, string> = {
  running: "status status-info", waiting: "status status-warning", succeeded: "status status-success", failed: "status status-error", stopped: "status",
}

type Props = {
  run: RunSummary
  flowName: string
  overlay: RunOverlay
  limits?: LimitsInForce
  onLimitsChanged(): void
  // A child Run's parent, when it's loaded, and its Flow's name, for the breadcrumb back to it.
  parentRun?: RunSummary
  parentFlowName?: string
  onParent?(runId: string): void
  // Pins the clock for tests; otherwise it ticks each second while the Run is live.
  now?: number
}

// A ticket key like PROJ-12; a pull request's "#12 head" or a schedule's "cron …" is shown as it is.
const TICKET = /^[A-Z][A-Z0-9_]*-\d+$/

// The picked Run in one line: what it is and how it went on the left, its time, spend and what can be done to it on the right.
export function RunHeader({ run, flowName, overlay, limits, onLimitsChanged, now, parentRun, parentFlowName, onParent }: Props) {
  const live = isLive(overlay)
  const clock = useClock(now === undefined && live)
  const [first = "", ...rest] = (run.subject ?? "").split(" ")
  const ticket = TICKET.test(first) ? first : undefined
  const title = ticket ? rest.join(" ") : run.subject ?? ""
  const spent = limits?.spentUsd ?? overlay.costUsd
  const meter = (
    <>
      <span>{usd(spent)}{limits && ` / ${usd(limits.budget.usd)}`}</span>
      {limits && <span className="w-20"><SpendMeter spentUsd={spent} limitUsd={limits.budget.usd} size="row" /></span>}
    </>
  )

  return (
    <header className="flex min-h-12 flex-col justify-center gap-1 border-b border-base-300 px-4 py-2 text-sm">
      {run.parent && <Breadcrumb run={run} flowName={flowName} parentRun={parentRun} parentFlowName={parentFlowName} onParent={onParent} />}
      <div className="flex items-center gap-3">
      <span className={overlay.pausedUntil ? "status" : DOT[overlay.status] ?? "status"} aria-hidden />
      <b className="shrink-0">{flowName}</b>
      {ticket && <span className="badge badge-sm badge-neutral font-mono">{ticket}</span>}
      {title && <span className="min-w-0 truncate" title={`${run.subject} · Run ${run.id}`}>{title}</span>}
      {overlay.pausedUntil
        ? <span className="badge badge-xs badge-ghost shrink-0 gap-1" title="Usage limit reached: it goes on by itself at the reset" data-paused><Clock3 className="size-3" aria-hidden />until {clockTime(overlay.pausedUntil, now ?? clock)}</span>
        : <span className={STATUS_BADGE[overlay.status] ?? "badge badge-xs"}>{overlay.status}</span>}
      <span className="flex-1" />
      <span className="font-mono text-xs text-base-content/60">{formatDuration(runDurationMs(overlay, now ?? clock))}</span>
      {limits && live
        ? <RunLimitControl limits={limits} onChanged={onLimitsChanged} trigger={meter} />
        : <span className="flex items-center gap-2 font-mono" aria-label="Spent">{meter}</span>}
      {/* The stream is ahead of the polled list, so a Run going again after a retry can be stopped at once. */}
      <StopRunButton run={{ ...run, status: overlay.status }} flowName={flowName} overlay={overlay} />
      {!live && <RetryButton run={{ ...run, status: overlay.status }} variant="panel" />}
      </div>
    </header>
  )
}

// ↰ FL0-251 Ticket to PR › ⧉ Review the PR, round 2: where a child Run came from, its parent part a way back to it.
function Breadcrumb({ run, flowName, parentRun, parentFlowName, onParent }: { run: RunSummary; flowName: string; parentRun?: RunSummary; parentFlowName?: string; onParent?(runId: string): void }) {
  const parentId = run.parent!.runId
  const [first = ""] = (parentRun?.subject ?? "").split(" ")
  const ticket = TICKET.test(first) ? first : undefined
  const round = roundOf(run)

  return (
    <nav aria-label="Parent Run" className="flex min-w-0 items-center gap-1 text-xs text-base-content/60">
      <button type="button" className="link link-hover flex min-w-0 items-center gap-1" title={`Open the parent Run ${parentId}`} onClick={() => onParent?.(parentId)}>
        <CornerLeftUp className="size-3.5 shrink-0" aria-hidden />
        {ticket && <span className="font-mono">{ticket}</span>}
        <span className="truncate">{parentRun ? parentFlowName ?? parentRun.flowId : shortId(parentId)}</span>
      </button>
      <span aria-hidden>›</span>
      <Workflow className="size-3.5 shrink-0" aria-label="Subflow" />
      <span className="truncate">{flowName}</span>
      {round && <span className="badge badge-xs badge-soft">round {round}</span>}
    </nav>
  )
}
