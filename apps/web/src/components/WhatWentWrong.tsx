import type { Flow } from "@fl0/graph"
import { CircleX, ExternalLink, X } from "lucide-react"
import { useEffect, useState } from "react"
import { api } from "../lib/api.ts"
import { actionsFor, findingsOf, needsYouFeed, pathOf, type Action } from "../lib/needsYou.ts"
import type { RetryInfo } from "../lib/retryForm.ts"
import type { RunEventView, RunSummary } from "../lib/runLog.ts"
import { RetryForm } from "./RetryForm.tsx"

const HEADINGS = { "out-of-tries": "Out of tries", budget: "Budget spent", "merge-conflict": "Merge conflict", other: "Failed" } as const

// onDismiss is the Needs you feed's unless given.
type Props = { run: RunSummary; events: RunEventView[]; flow: Flow; retry?: RetryInfo; onDismiss?: (runId: string, finishedAt?: string) => Promise<void> }

// At the top of a failed Run, or one stopped on its budget, above its Logs: what went wrong and where, the path it took, what is still open, then the Retry form and the actions, main first.
export function WhatWentWrong({ run, events, flow, retry: given, onDismiss = needsYouFeed.dismiss }: Props) {
  const [retry, setRetry] = useState<RetryInfo | undefined>(given)
  const [dismissed, setDismissed] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (given) return
    let live = true
    api.retryInfo(run.id).then(r => live && setRetry(r), () => live && setRetry({ retryable: false }))

    return () => { live = false }
  }, [run.id, given])

  // The server's reading, the same a Needs you row shows; until it answers, nothing is claimed.
  const cause = retry?.cause ?? "other"
  // A stopped Run is shown only once the server says its budget ran out, as Needs you lists it; one a person stopped is theirs already.
  const budgetStop = run.status === "stopped" && retry?.cause === "budget"
  const pr = retry?.pr
  const { main, also } = actionsFor(cause, Boolean(pr))
  const path = pathOf(events)
  const findings = findingsOf(events)
  const stoppedAt = retry?.from
  const labelOf = (id: string) => flow.nodes.find(n => n.id === id)?.label || id
  const name = (id: string) => <span className="font-medium">{labelOf(id)}</span>
  // The server's words for the cause, which name a Node by its label; the heading names the Node it stopped at, so that isn't said twice.
  const prefix = stoppedAt ? `${labelOf(stoppedAt)}: ` : undefined
  const said = retry?.causeText && prefix && retry.causeText.startsWith(prefix) ? retry.causeText.slice(prefix.length) : retry?.causeText
  const act = (a: Action) => {
    if (a.kind === "open-pr" && pr) window.open(pr, "_blank", "noopener")
    if (a.kind === "dismiss") {
      setError(undefined)
      onDismiss(run.id, run.finishedAt).then(() => setDismissed(true), (err: unknown) => setError(err instanceof Error ? err.message : String(err)))
    }
  }
  const button = (a: Action, primary: boolean) => (
    <button key={a.label} type="button" className={primary ? "btn btn-sm btn-primary" : "btn btn-sm btn-ghost"} onClick={() => act(a)}>
      {a.kind === "open-pr" ? <ExternalLink size={14} aria-hidden /> : <X size={14} aria-hidden />}{a.label}
    </button>
  )
  // The form's own send button is the retry action; the others follow it, in the table's order.
  const retryAction = [main, ...also].find(a => a.kind === "retry")
  const rest = [main, ...also].filter(a => a.kind !== "retry")

  if (run.status !== "failed" && !budgetStop) return null

  return (
    <section aria-label="What went wrong" className="m-2 flex max-h-[50vh] shrink-0 flex-col gap-3 overflow-y-auto rounded-box border border-error/30 bg-error/5 p-3">
      <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
        <CircleX size={18} className="text-error" aria-hidden />
        {HEADINGS[cause]}
        {stoppedAt && <span className="flex items-center gap-1 font-normal">at {name(stoppedAt)}</span>}
      </h2>
      {said && <p className="text-sm text-base-content/70">{said}</p>}
      {path.length > 0 && (
        <ol aria-label="Path taken" className="flex flex-wrap items-center gap-1 text-sm">
          {path.map(({ nodeId, rounds }, i) => (
            <li key={nodeId} className="flex items-center gap-1">
              {i > 0 && <span className="text-base-content/40">→</span>}
              {name(nodeId)}
              {rounds > 1 && <span className="badge badge-xs badge-neutral">×{rounds}</span>}
            </li>
          ))}
        </ol>
      )}
      {findings.length > 0 && (
        <div aria-label="Still open">
          <h3 className="text-sm font-semibold">Still open</h3>
          <ul className="list-disc pl-5 text-sm">{findings.map((f, i) => <li key={i}>{f}</li>)}</ul>
        </div>
      )}
      {retry && retryAction?.kind === "retry" && <RetryForm runId={run.id} preset={retryAction.preset} submitLabel={retryAction.label} />}
      <div className="flex flex-wrap gap-2">
        {rest.map(a => button(a, a === main))}
        {dismissed && <span className="self-center text-xs text-base-content/60">Dismissed from Needs you</span>}
        {error && <span role="alert" className="self-center text-xs text-error">{error}</span>}
      </div>
    </section>
  )
}
