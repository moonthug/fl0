import { Square } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { api } from "../lib/api.ts"
import { isActive } from "../lib/runList.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { isLive, overlayOf, type RunOverlay } from "../lib/runOverlay.ts"
import { useRun } from "../lib/useRun.ts"

type Props = {
  run: RunSummary
  flowName: string
  // The Run's stream where the caller already reads it; without it the button reads what it needs itself.
  overlay?: RunOverlay
  // The Run's stream said it finished, so a list that polls can read again at once.
  onStopped?: () => void
}

type Phase = { kind: "idle" } | { kind: "asking"; sending: boolean; error?: string } | { kind: "stopping" } | { kind: "finished"; status: string }

// Stops a Run that is going, after asking; a Run that has finished shows nothing.
export function StopRunButton({ run, flowName, overlay, onStopped }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" })

  // The stream is ahead of the polled list, so either one saying the Run finished is enough.
  if (!isActive(run) || (overlay && !isLive(overlay))) return null
  if (phase.kind === "finished") return <span role="status" className="shrink-0 text-xs text-base-content/60">Already {phase.status}</span>

  const confirm = async () => {
    setPhase({ kind: "asking", sending: true })
    // A server that can't be reached is a refusal like any other, so the dialog says why and Stop can be pressed again.
    const result = await api.stop(run.id).catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }))
    if (result.ok) return setPhase({ kind: "stopping" })
    if ("finished" in result) {
      setPhase({ kind: "finished", status: result.finished })

      return onStopped?.()
    }
    setPhase({ kind: "asking", sending: false, error: result.error })
  }

  if (phase.kind === "stopping") {
    return (
      <button type="button" className="btn btn-ghost btn-xs btn-square shrink-0" disabled aria-label="Stopping" title="Stopping">
        <span className="loading loading-spinner loading-xs" aria-hidden />
        {!overlay && <UntilFinished runId={run.id} onFinished={onStopped} />}
      </button>
    )
  }

  return (
    <>
      <button type="button" className="btn btn-ghost btn-xs btn-square shrink-0 text-error" aria-label="Stop" title="Stop" onClick={() => setPhase({ kind: "asking", sending: false })}>
        <Square size={14} aria-hidden />
      </button>
      {phase.kind === "asking" && (
        <ConfirmStop
          runId={run.id}
          flowName={flowName}
          spentUsd={overlay?.costUsd}
          sending={phase.sending}
          error={phase.error}
          onConfirm={() => void confirm()}
          onKeep={() => setPhase({ kind: "idle" })}
        />
      )}
    </>
  )
}

type ConfirmProps = { runId: string; flowName: string; spentUsd?: number; sending: boolean; error?: string; onConfirm(): void; onKeep(): void }

function ConfirmStop({ runId, flowName, spentUsd, sending, error, onConfirm, onKeep }: ConfirmProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  // undefined while it is read, null when it can't be: the question is still asked, without the spend.
  const [read, setRead] = useState<number | null>()
  const spent = spentUsd ?? read

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  useEffect(() => {
    if (spentUsd !== undefined) return
    let live = true
    api.run(runId)
      .then(detail => live && setRead(overlayOf(runId, detail.events).costUsd))
      .catch(() => live && setRead(null))

    return () => { live = false }
  }, [runId, spentUsd])

  return (
    <dialog ref={dialog} className="modal" onClose={onKeep} aria-label="Stop the Run">
      {/* Its own text classes: beside a Run's status it would take that status's size, colour and no-wrap. */}
      <div className="modal-box max-w-sm whitespace-normal text-left text-base font-normal text-base-content">
        <h3 className="font-bold">Stop this Run of {flowName}?</h3>
        <p className="py-3 text-sm">
          {spent === undefined && <span className="loading loading-spinner loading-xs mr-1" aria-label="Reading what the Run has spent" />}
          {typeof spent === "number" && <>It has spent ${spent.toFixed(2)}. </>}
          A stopped Run can't be started again.
        </p>
        {error && <p role="alert" className="pb-3 text-sm text-error">{error}</p>}
        <div className="modal-action mt-0">
          <button type="button" className="btn btn-sm btn-ghost" onClick={onKeep}>Keep running</button>
          <button type="button" className="btn btn-sm btn-error" disabled={sending} onClick={onConfirm}>Stop</button>
        </div>
      </div>
    </dialog>
  )
}

// Follows the Run's stream only while it is being stopped, and says once when it has finished.
function UntilFinished({ runId, onFinished }: { runId: string; onFinished?: () => void }) {
  const { overlay } = useRun(runId)
  const finished = !isLive(overlay)

  useEffect(() => {
    if (finished) onFinished?.()
  }, [finished])

  return null
}
