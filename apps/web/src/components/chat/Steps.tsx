import { useState } from "react"
import { Check, ChevronRight, X } from "lucide-react"
import { Spinner, TextShimmer } from "./Loader.tsx"
import type { StepProps, StepStatus, StepsProps } from "./types.ts"

function StatusIcon({ status }: { status: StepStatus }) {
  if (status === "running") return <span className="text-primary"><Spinner /></span>
  if (status === "done") return <Check size={12} aria-hidden className="shrink-0 text-success" />

  return <X size={12} aria-hidden className="shrink-0 text-error" />
}

const STATUS_WORD: Record<StepStatus, string> = { running: "running", done: "done", failed: "failed" }

export function Step({ step }: StepProps) {
  // A failure's detail is the reason, so it starts open.
  const [open, setOpen] = useState(step.status === "failed")
  const row = (
    <>
      <StatusIcon status={step.status} />
      <span className="sr-only">{STATUS_WORD[step.status]}:</span>
      {step.status === "running" ? <TextShimmer>{step.label}</TextShimmer> : <span className={step.status === "failed" ? "text-error" : "opacity-80"}>{step.label}</span>}
    </>
  )

  if (!step.detail) return <li className="flex items-center gap-2 py-0.5" data-status={step.status}>{row}</li>

  return (
    <li className="flex flex-col py-0.5" data-status={step.status}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-2 rounded-field text-left focus-visible:outline-2 focus-visible:outline-primary">
        {row}
        <ChevronRight size={12} aria-hidden className={open ? "shrink-0 rotate-90 opacity-50 motion-safe:transition-transform" : "shrink-0 opacity-50 motion-safe:transition-transform"} />
      </button>
      {open && <pre className="mt-1 ml-5 max-h-40 overflow-auto rounded-field bg-base-200 p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere">{step.detail}</pre>}
    </li>
  )
}

export function Steps({ steps }: StepsProps) {
  const [expanded, setExpanded] = useState(false)
  const allDone = steps.length > 0 && steps.every(s => s.status === "done")
  const list = (
    <ul aria-live="polite" className="flex flex-col border-l-2 border-base-300 pl-3 text-xs">
      {steps.map(step => <Step key={step.id} step={step} />)}
    </ul>
  )

  if (!allDone) return list

  return (
    <div className="flex flex-col gap-1 text-xs">
      <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} className="flex items-center gap-2 self-start rounded-field opacity-70 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-primary">
        <Check size={12} aria-hidden className="text-success" />
        <span>{steps.length} {steps.length === 1 ? "step" : "steps"} done</span>
        <ChevronRight size={12} aria-hidden className={expanded ? "rotate-90 motion-safe:transition-transform" : "motion-safe:transition-transform"} />
      </button>
      {expanded && list}
    </div>
  )
}
