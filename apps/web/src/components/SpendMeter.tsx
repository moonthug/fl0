import { usd } from "../lib/useLimits.ts"

type Props = {
  spentUsd: number
  limitUsd: number
  // The Flow's own limit, marked on the bar when the Run's differs from it.
  flowUsd?: number
  size: "panel" | "row"
}

// Full class strings, so Tailwind sees them whole.
const TRACK = { panel: "relative h-1.5 w-full rounded-full bg-base-300", row: "relative h-1 w-full rounded-full bg-base-300" }
const FILL = { ok: "absolute inset-y-0 left-0 rounded-full bg-success", near: "absolute inset-y-0 left-0 rounded-full bg-error" }
const MARK = { panel: "absolute -top-1 h-3.5 w-0.5 -translate-x-1/2 rounded bg-primary", row: "absolute -top-1 h-3 w-0.5 -translate-x-1/2 rounded bg-primary" }

const percent = (r: number) => `${Math.round(Math.min(Math.max(r, 0), 1) * 1000) / 10}%`

// How much of its limit a Run has spent: the error colour from 90%, and the Flow's own value marked when overridden.
export function SpendMeter({ spentUsd, limitUsd, flowUsd, size }: Props) {
  const ratio = limitUsd > 0 ? spentUsd / limitUsd : 1
  const marked = flowUsd !== undefined && flowUsd !== limitUsd

  return (
    <div className="flex flex-col gap-1">
      <div className={TRACK[size]} role="meter" aria-label="Spent of the limit" aria-valuenow={spentUsd} aria-valuemin={0} aria-valuemax={limitUsd}>
        <div data-fill="" className={ratio >= 0.9 ? FILL.near : FILL.ok} style={{ width: percent(ratio) }} />
        {marked && <div className={MARK[size]} style={{ left: percent(flowUsd / limitUsd) }} aria-label={`the Flow's own ${usd(flowUsd)}`} title={`the Flow's own ${usd(flowUsd)}`} />}
      </div>
      {marked && size === "panel" && (
        <div className="relative h-4 text-xs text-primary">
          <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: percent(flowUsd / limitUsd) }}>▲ Flow {usd(flowUsd)}</span>
        </div>
      )}
    </div>
  )
}
