import { CircleAlert, Pencil, TriangleAlert, X } from "lucide-react"
import { useRef, useState, type ReactNode } from "react"
import { api, type LimitsInForce } from "../lib/api.ts"
import { usd } from "../lib/useLimits.ts"
import { NOT_APPLIED, usePendingLimit } from "../lib/usePendingLimit.ts"

type ControlProps = {
  limits: LimitsInForce
  // A change was applied, so the caller reads the limits again.
  onChanged(): void
  // Shown on the button in place of "Limit", as the Run header's spend meter is.
  trigger?: ReactNode
}

const PENDING = "Pending: waiting for the process driving the Run"

// The Run panel's Limit button and its form; a change queued for another process shows as pending until the limits show it.
export function RunLimitControl({ limits, onChanged, trigger }: ControlProps) {
  const [open, setOpen] = useState(false)
  const { pending, notApplied, queue, dismiss } = usePendingLimit<number>(String(limits.budget.usd), want => limits.budget.usd === want)
  const waiting = pending !== undefined && limits.budget.usd !== pending

  return (
    <div className="relative shrink-0">
      <button type="button" className={trigger ? "btn btn-ghost btn-sm gap-2 font-mono font-normal" : "btn btn-outline btn-xs gap-1"} aria-label={trigger ? "Spend" : "Limit"} title={trigger ? "Change this Run's limit" : undefined} aria-expanded={open} onClick={() => { setOpen(o => !o); dismiss() }}>
        {waiting
          ? <span className="loading loading-spinner loading-xs text-warning" aria-label={PENDING} title={PENDING} />
          : notApplied
            ? <TriangleAlert size={12} className="text-warning" aria-label={NOT_APPLIED}><title>{NOT_APPLIED}</title></TriangleAlert>
            : !trigger && <Pencil size={12} aria-hidden />}
        {trigger ?? "Limit"}
      </button>
      {open && (
        <RunLimitForm
          runId={limits.runId}
          spentUsd={limits.spentUsd}
          usd={pending ?? limits.budget.usd}
          flowUsd={limits.budget.flowUsd}
          onDone={(queued?: number) => {
            setOpen(false)
            if (queued !== undefined) queue(queued)
            onChanged()
          }}
          onCancel={() => setOpen(false)}
        />
      )}
    </div>
  )
}

type FormProps = {
  runId: string
  spentUsd: number
  usd: number
  flowUsd: number
  // Saved: with the value when it was queued for another process rather than applied here.
  onDone(queued?: number): void
  onCancel(): void
}

// Why a budget can't be saved, checked before anything is posted.
function problemOf(value: number, spentUsd: number): string | undefined {
  if (!Number.isFinite(value) || value <= 0) return "Give a positive number of dollars"
  if (value < spentUsd) return `Can't be below the ${usd(spentUsd)} already spent`
}

// A small form with the Run's budget; a value below what is spent is refused here, with the reason.
export function RunLimitForm({ runId, spentUsd, usd: current, flowUsd, onDone, onCancel }: FormProps) {
  const [text, setText] = useState(String(current))
  const [sending, setSending] = useState(false)
  // Set at once, unlike sending, so a second submit before the next render posts nothing.
  const posting = useRef(false)
  const [refused, setRefused] = useState<string>()
  const value = Number(text)
  const problem = text.trim() === "" ? "Give a positive number of dollars" : problemOf(value, spentUsd)
  const reason = problem ?? refused
  const bump = (to: number) => {
    setText(String(Math.round(to * 100) / 100))
    setRefused(undefined)
  }

  const save = async () => {
    if (problem || posting.current) return
    posting.current = true
    setSending(true)
    const result = await api.setLimits(runId, { budgetUsd: value }).catch((err: unknown) => ({ kind: "refused" as const, reason: err instanceof Error ? err.message : String(err) }))
    posting.current = false
    setSending(false)
    if (result.kind === "refused") return setRefused(result.reason)
    onDone(result.kind === "queued" ? value : undefined)
  }

  return (
    <form
      className="absolute right-0 top-full z-20 mt-2 flex w-72 flex-col gap-2 rounded-box border border-base-300 bg-base-100 p-3 text-left text-sm font-normal shadow-xl"
      aria-label="Run budget"
      onSubmit={e => {
        e.preventDefault()
        void save()
      }}
    >
      <div className="flex items-center gap-2">
        <h3 className="font-semibold">Run budget</h3>
        <span className="badge badge-ghost badge-sm">this Run</span>
        <button type="button" className="btn btn-ghost btn-xs btn-square ml-auto" aria-label="Close" onClick={onCancel}><X size={14} /></button>
      </div>
      <label className={reason ? "input input-sm input-error w-full" : "input input-sm w-full"}>
        <span className="opacity-60">$</span>
        <input
          type="number"
          min={0}
          step="0.01"
          className="grow"
          aria-label="Run budget"
          aria-invalid={Boolean(reason)}
          value={text}
          onChange={e => {
            setText(e.target.value)
            setRefused(undefined)
          }}
        />
        <span className="text-xs opacity-60">Flow: {usd(flowUsd)}</span>
      </label>
      {reason && <p role="alert" className="flex items-center gap-1 text-xs text-error"><CircleAlert size={12} aria-hidden />{reason}</p>}
      <div className="flex gap-1">
        <button type="button" className="btn btn-ghost btn-xs border-base-300" onClick={() => bump(current + 5)}>+$5</button>
        <button type="button" className="btn btn-ghost btn-xs border-base-300" onClick={() => bump(current + 10)}>+$10</button>
        <button type="button" className="btn btn-ghost btn-xs border-base-300" onClick={() => bump(current * 2)}>×2</button>
      </div>
      <div className="flex items-center gap-2">
        <button type="submit" className="btn btn-primary btn-sm" disabled={Boolean(problem) || sending}>Save</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>Cancel</button>
        <span className="ml-auto text-xs opacity-50">only this Run</span>
      </div>
    </form>
  )
}
