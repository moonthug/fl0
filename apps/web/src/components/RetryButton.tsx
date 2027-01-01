import { RotateCcw, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { canRetry, type Cause } from "../lib/retryForm.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { NodeName, type NamedNode } from "./NodeName.tsx"
import { refIn } from "../lib/questions.ts"
import { RetryForm } from "./RetryForm.tsx"

type Props = {
  run: RunSummary
  // The panel's button is filled, the list's is quiet, as in the design.
  variant?: "list" | "panel"
}

// Retries a Run that didn't succeed, after a form filled in from what the Run did; other Runs show nothing.
export function RetryButton({ run, variant = "list" }: Props) {
  const [open, setOpen] = useState(false)
  if (!canRetry(run.status)) return null

  return (
    <>
      <button
        type="button"
        className={variant === "panel" ? "btn btn-xs btn-soft btn-primary shrink-0" : "btn btn-xs btn-ghost shrink-0 text-base-content/70"}
        onClick={() => setOpen(true)}
        title="Retry this Run"
      >
        <RotateCcw size={12} aria-hidden />Retry
      </button>
      {open && <RetryDialog run={run} onClose={() => setOpen(false)} />}
    </>
  )
}

// The Retry form in a dialog, filled in for the cause when one is given.
export function RetryDialog({ run, preset, title = "Retry", submitLabel, onClose }: { run: RunSummary; preset?: Cause; title?: string; submitLabel?: string; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [loaded, setLoaded] = useState<{ failedAt?: NamedNode }>()

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  const name = refIn(run.subject) ?? `Run ${run.id.slice(0, 8)}`

  return (
    <dialog ref={dialog} className="modal" onClose={onClose} aria-label="Retry the Run">
      <div className="modal-box max-w-lg whitespace-normal text-left text-base font-normal text-base-content">
        <div className="mb-4 flex items-center gap-2">
          <RotateCcw size={18} aria-hidden />
          <h3 className="text-lg font-bold">{title} {name}</h3>
          {loaded && <span className="badge badge-sm badge-neutral">{run.status}</span>}
          {loaded?.failedAt && <span className="flex min-w-0 items-center gap-1 text-sm">at <NodeName {...loaded.failedAt} /></span>}
          <span className="flex-1" />
          <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label="Close" onClick={onClose}><X size={16} aria-hidden /></button>
        </div>
        <RetryForm runId={run.id} {...(preset && { preset })} {...(submitLabel && { submitLabel })} onClose={onClose} onLoaded={setLoaded} />
      </div>
    </dialog>
  )
}
