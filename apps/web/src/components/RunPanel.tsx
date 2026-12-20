import { useEffect, useRef, useState, type ReactNode } from "react"
import { DollarSign } from "lucide-react"
import type { LimitsInForce } from "../lib/api.ts"
import { clockOf, usd } from "../lib/useLimits.ts"
import { RunLimitControl } from "./RunLimitForm.tsx"
import { SpendMeter } from "./SpendMeter.tsx"
import { isLive, runDurationMs, type RunNodeStatus, type RunOverlay } from "../lib/runOverlay.ts"

// Full class strings, so Tailwind sees them whole.
const STEP: Record<RunNodeStatus["kind"], string> = {
  running: "step step-info",
  finished: "step step-success",
  waiting: "step step-warning",
  failed: "step step-error",
  "timed-out": "step step-neutral",
  stopped: "step step-neutral",
}

const ROW = "cursor-pointer text-start hover:text-primary"
const ROW_PICKED = "cursor-pointer text-start font-semibold text-primary"

const STATUS_TEXT: Record<string, string> = { running: "text-info", waiting: "text-warning", succeeded: "text-success", failed: "text-error" }

type Props = {
  overlay: RunOverlay
  labelOf: (nodeId: string) => string
  now?: number
  onClose?: () => void
  // What the Run is about, shown in place of its raw id.
  subject?: string
  picked?: string
  onPick?: (nodeId: string) => void
  // What can be done to the Run, beside its status: Stop while it goes.
  actions?: ReactNode
  // What the Run has spent against the limit in force; the spend meter shows only once they are read.
  limits?: LimitsInForce
  onLimitsChanged?: () => void
}

// The live Run beside the canvas: each Node it started, in order, and what it has cost and taken so far.
// A column of its own, not over the canvas, so it never hides the Nodes whose badges are changing.
// `now` pins the clock for tests; otherwise it ticks each second while the Run is live.
// With onPick each row is a button that picks its Node, and `picked` marks the rows of the Node whose log is open.
export function RunPanel({ overlay, labelOf, now, onClose, subject, picked, onPick, actions, limits, onLimitsChanged }: Props) {
  const clock = useClock(now === undefined && isLive(overlay))
  const duration = runDurationMs(overlay, now ?? clock)
  const last = useRef<HTMLLIElement>(null)

  // The newest step is the one to watch, so a new one scrolls into view; nearest leaves the stats where they are.
  useEffect(() => {
    last.current?.scrollIntoView({ block: "nearest" })
  }, [overlay.steps.length])

  return (
    <aside className="flex w-72 shrink-0 flex-col gap-3 border-l border-base-300 bg-base-200 p-4" aria-label="Run">
      <div className="flex items-center justify-between">
        {subject
          ? <h2 className="min-w-0 truncate text-sm font-semibold" title={`${subject} · Run ${overlay.runId}`}>{subject}</h2>
          : <h2 className="text-sm font-semibold">Run <code className="text-xs opacity-60">{overlay.runId}</code></h2>}
        {onClose && <button type="button" className="btn btn-ghost btn-xs btn-square" onClick={onClose} aria-label="Hide the Run">✕</button>}
      </div>
      {limits && <RunSpend limits={limits} editable={isLive(overlay)} onChanged={onLimitsChanged ?? (() => {})} />}
      <div className="stats stats-vertical shrink-0 bg-base-100">
        <div className="stat py-2">
          <div className="stat-title">Status</div>
          <div className={`stat-value flex items-center justify-between gap-2 text-lg ${STATUS_TEXT[overlay.status] ?? ""}`}>{overlay.status}{actions}</div>
        </div>
        {!limits && (
          <div className="stat py-2">
            <div className="stat-title">Cost</div>
            <div className="stat-value text-lg">${overlay.costUsd.toFixed(2)}</div>
          </div>
        )}
        <div className="stat py-2">
          <div className="stat-title">Duration</div>
          <div className="stat-value text-lg">{formatDuration(duration)}</div>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {overlay.steps.length > 0 && (
          <ul className="steps steps-vertical w-full text-sm">
            {overlay.steps.map((s, i) => (
              <li key={i} ref={i === overlay.steps.length - 1 ? last : undefined} className={`${STEP[s.status.kind]} text-start`}>
                {onPick
                  ? <button type="button" className={s.nodeId === picked ? ROW_PICKED : ROW} aria-pressed={s.nodeId === picked} onClick={() => onPick(s.nodeId)}>{labelOf(s.nodeId)}</button>
                  : labelOf(s.nodeId)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  )
}

// Spent of the limit in force, and, when it was changed for this Run, the Flow's own value and who changed it.
function RunSpend({ limits, editable, onChanged }: { limits: LimitsInForce; editable: boolean; onChanged(): void }) {
  const { spentUsd, budget } = limits
  const overridden = budget.usd !== budget.flowUsd
  const near = budget.usd > 0 && spentUsd / budget.usd >= 0.9

  return (
    <section className="flex shrink-0 flex-col gap-2 rounded-box border border-base-300 bg-base-100 p-3" aria-label="Spend">
      <div data-spend-header="" className="flex items-center gap-2">
        <DollarSign size={14} className={near ? "shrink-0 text-error" : "shrink-0 opacity-60"} aria-hidden />
        {/* Wraps rather than clips, so the badge stays in this row beside a narrow panel's Limit button. */}
        <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 text-sm">
          <span className="whitespace-nowrap">Spent <span className={near ? "text-base font-bold text-error" : "text-base font-bold"}>{usd(spentUsd)}</span> <span className="opacity-60">of {usd(budget.usd)}</span></span>
          {overridden && <span className="badge badge-primary badge-soft badge-sm">this Run</span>}
        </p>
        {editable && <RunLimitControl limits={limits} onChanged={onChanged} />}
      </div>
      <SpendMeter spentUsd={spentUsd} limitUsd={budget.usd} flowUsd={overridden ? budget.flowUsd : undefined} size="panel" />
      {overridden && (
        <p className="text-xs opacity-80">
          {budget.usd >= budget.flowUsd ? "Raised" : "Lowered"} to {usd(budget.usd)} by {budget.by}{budget.at && ` at ${clockOf(budget.at)}`}
        </p>
      )}
    </section>
  )
}

export function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h) return `${h}h ${m}m`

  return m ? `${m}m ${s}s` : `${s}s`
}

function useClock(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])

  return now
}
