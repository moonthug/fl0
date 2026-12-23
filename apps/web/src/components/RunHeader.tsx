import type { LimitsInForce } from "../lib/api.ts"
import { formatDuration, useClock } from "../lib/duration.ts"
import type { RunSummary } from "../lib/runLog.ts"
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
  // Pins the clock for tests; otherwise it ticks each second while the Run is live.
  now?: number
}

// A ticket key like PROJ-12; a pull request's "#12 head" or a schedule's "cron …" is shown as it is.
const TICKET = /^[A-Z][A-Z0-9_]*-\d+$/

// The picked Run in one line: what it is and how it went on the left, its time, spend and what can be done to it on the right.
export function RunHeader({ run, flowName, overlay, limits, onLimitsChanged, now }: Props) {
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
    <header className="flex min-h-12 items-center gap-3 border-b border-base-300 px-4 py-2 text-sm">
      <span className={DOT[overlay.status] ?? "status"} aria-hidden />
      <b className="shrink-0">{flowName}</b>
      {ticket && <span className="badge badge-sm badge-neutral font-mono">{ticket}</span>}
      {title && <span className="min-w-0 truncate" title={`${run.subject} · Run ${run.id}`}>{title}</span>}
      <span className={STATUS_BADGE[overlay.status] ?? "badge badge-xs"}>{overlay.status}</span>
      <span className="flex-1" />
      <span className="font-mono text-xs text-base-content/60">{formatDuration(runDurationMs(overlay, now ?? clock))}</span>
      {limits && live
        ? <RunLimitControl limits={limits} onChanged={onLimitsChanged} trigger={meter} />
        : <span className="flex items-center gap-2 font-mono" aria-label="Spent">{meter}</span>}
      {/* The stream is ahead of the polled list, so a Run going again after a retry can be stopped at once. */}
      <StopRunButton run={{ ...run, status: overlay.status }} flowName={flowName} overlay={overlay} />
      {!live && <RetryButton run={{ ...run, status: overlay.status }} variant="panel" />}
    </header>
  )
}
