import { RotateCcw, TriangleAlert, X } from "lucide-react"
import type { Flow } from "@fl0/graph"
import { useEffect, useId, useRef, useState } from "react"
import { api } from "../lib/api.ts"
import { canRetry, retryForm, type RetryForm } from "../lib/retryForm.ts"
import { formatRoute } from "../lib/route.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { announceRetry } from "../lib/useRun.ts"
import { NodeSelect } from "./IconSelect.tsx"
import { nodeIn, NodeName, type NamedNode } from "./NodeName.tsx"
import { NodeStack } from "./NodeStack.tsx"
import { refIn } from "../lib/questions.ts"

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

type Loaded = { form: RetryForm; flow: Flow; failedAt?: NamedNode }

function RetryDialog({ run, onClose }: { run: RunSummary; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [loaded, setLoaded] = useState<Loaded | { error: string }>()

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
    let live = true
    const rest = Promise.all([api.run(run.id), api.runFlow(run.id), api.limits(run.id)])
    rest.catch(() => {})
    // The server's refusal is the answer when there is one, even if the Run's Flow or limits can't be read.
    api.retryInfo(run.id)
      .then(async retry => {
        if (!retry.retryable && retry.needs !== "budget") throw new Error(retry.reason || "the server won't retry this Run")
        const [detail, { flow }, limits] = await rest
        if (!live) return
        const form = retryForm({ retry, events: detail.events, flow, limits })
        const failed = detail.events.findLast(e => e.kind === "node.failed")?.nodeId
        setLoaded({ form, flow, failedAt: failed ? nodeIn(flow)(failed) : undefined })
      })
      .catch((err: unknown) => live && setLoaded({ error: err instanceof Error ? err.message : String(err) }))

    return () => { live = false }
  }, [run.id])

  const name = refIn(run.subject) ?? `Run ${run.id.slice(0, 8)}`

  return (
    <dialog ref={dialog} className="modal" onClose={onClose} aria-label="Retry the Run">
      <div className="modal-box max-w-lg whitespace-normal text-left text-base font-normal text-base-content">
        <div className="mb-4 flex items-center gap-2">
          <RotateCcw size={18} aria-hidden />
          <h3 className="text-lg font-bold">Retry {name}</h3>
          {loaded && "form" in loaded && <span className="badge badge-sm badge-neutral">{run.status}</span>}
          {loaded && "form" in loaded && loaded.failedAt && <span className="flex min-w-0 items-center gap-1 text-sm">at <NodeName {...loaded.failedAt} /></span>}
          <span className="flex-1" />
          <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label="Close" onClick={onClose}><X size={16} aria-hidden /></button>
        </div>
        {!loaded && <span className="loading loading-spinner loading-sm" aria-label="Reading the Run" />}
        {loaded && "error" in loaded && <p role="alert" className="text-sm text-error">{loaded.error}</p>}
        {loaded && "form" in loaded && <Fields runId={run.id} form={loaded.form} flow={loaded.flow} onClose={onClose} />}
      </div>
    </dialog>
  )
}

const ROW = "grid grid-cols-[7rem_1fr] items-center gap-3"
const BOX = "input input-sm w-full"

function Fields({ runId, form, flow, onClose }: { runId: string; form: RetryForm; flow: Flow; onClose(): void }) {
  const [from, setFrom] = useState(form.from)
  const [budget, setBudget] = useState(String(form.budgetUsd))
  const [attempts, setAttempts] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()

  const name = (id: string) => <NodeName {...(nodeIn(flow)(id) ?? { label: id })} />
  const kept = form.kept(from)
  const fromId = useId()
  const fromNodes = form.startedNodes.map(n => ({ ...n, ...nodeIn(flow)(n.id), ...(n.id === form.from && { note: form.fromNote }) }))
  const tries = form.attemptsOf(from)
  const triesText = attempts[from] ?? String(tries.value)
  const budgetUsd = Number(budget)
  const takesAttempts = form.takesAttempts(from)
  const triesOk = !takesAttempts || (Number.isInteger(Number(triesText)) && Number(triesText) >= 1)
  const ok = !form.refusal && budget.trim() !== "" && form.budgetOk(budgetUsd) && triesOk

  const submit = async () => {
    setSending(true)
    setError(undefined)
    // Only the shown field is sent: one left half-edited on another Node was never checked.
    const maxAttempts = Number(triesText)
    const result = await api
      .retry(runId, {
        // The server's own default is left to it, so a stop between Nodes resumes the next one.
        ...(from !== form.defaultFrom && { from }),
        ...((form.budgetRequired || budgetUsd !== form.budgetUsd) && { budgetUsd }),
        ...(takesAttempts && maxAttempts !== tries.value && { nodes: { [from]: { maxAttempts } } }),
      })
      .catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }))
    setSending(false)
    if (!result.ok) return setError(result.error)
    location.hash = formatRoute({ page: "runs", runId: result.runId })
    announceRetry(result.runId)
    onClose()
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={e => (e.preventDefault(), void submit())}>
      <div className={ROW}>
        <span className="text-sm font-semibold">From Node</span>
        <NodeSelect id={fromId} label="From Node" value={from} onChange={setFrom} nodes={fromNodes} />
      </div>
      <label className={ROW}>
        <span className="text-sm font-semibold">Run budget</span>
        <span className={`${BOX} ${ok || !form.budgetRequired ? "" : "input-error"}`}>
          <span className="text-base-content/60">${form.currentBudgetUsd} →</span>
          <span>$</span>
          <input type="number" min={0} step="any" required={form.budgetRequired} aria-label="Run budget" className="grow" value={budget} onChange={e => setBudget(e.target.value)} />
          <span className="font-mono text-xs text-base-content/60">${form.spentUsd.toFixed(2)} spent</span>
        </span>
      </label>
      {form.budgetRequired && <p className="-mt-1 pl-[7.75rem] text-xs text-warning">The Run stopped on its budget: give it more than ${form.spentUsd.toFixed(2)} to go on.</p>}
      {takesAttempts && <label className={ROW}>
        <span className="text-sm font-semibold">Attempts</span>
        <span className={BOX}>
          {name(from)}
          <input type="number" min={1} step={1} aria-label="Attempts" className="grow" value={triesText} onChange={e => setAttempts(a => ({ ...a, [from]: e.target.value }))} />
          <span className="text-xs text-base-content/60">Flow: {tries.flow}</span>
        </span>
      </label>}
      <p className="text-sm">Keeps {kept} finished Node{kept === 1 ? "" : "s"} and the Run's worktree. {name(from)} runs again from its start.</p>
      {form.countsNote && <p className="text-sm">{form.countsNote}</p>}
      {form.failurePath.length > 0 && (
        <div className="alert alert-warning alert-soft items-start text-sm">
          <TriangleAlert size={14} className="mt-0.5" aria-hidden />
          <div className="flex min-w-0 flex-col gap-2">
            <p>This Run already ran its failure path. Retry doesn't undo it.</p>
            <NodeStack label="Failure path" nodes={form.failurePath.map(id => ({ id, ...(nodeIn(flow)(id) ?? { label: id }) }))} />
          </div>
        </div>
      )}
      {(error ?? form.refusal) && <p role="alert" className="text-sm text-error">{error ?? form.refusal}</p>}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-sm btn-primary" disabled={!ok || sending}>
          {sending ? <span className="loading loading-spinner loading-xs" aria-hidden /> : <RotateCcw size={14} aria-hidden />}Retry Run
        </button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>Cancel</button>
      </div>
    </form>
  )
}
