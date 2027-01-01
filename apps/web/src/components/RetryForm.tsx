import { RotateCcw, TriangleAlert } from "lucide-react"
import type { Flow } from "@fl0/graph"
import { useEffect, useId, useState } from "react"
import { api } from "../lib/api.ts"
import { retryForm, type Cause, type RetryForm as Form } from "../lib/retryForm.ts"
import { formatRoute } from "../lib/route.ts"
import { announceRetry } from "../lib/useRun.ts"
import { NodeSelect } from "./IconSelect.tsx"
import { nodeIn, NodeName, type NamedNode } from "./NodeName.tsx"
import { NodeStack } from "./NodeStack.tsx"

type Props = {
  runId: string
  // Fills the form in for what went wrong; nothing starts until the person sends it.
  preset?: Cause
  // What the send button says: Try again, Add to the budget or Retry Run.
  submitLabel?: string
  onClose?(): void
  onLoaded?(loaded: { failedAt?: NamedNode }): void
}

// The one Retry form: the Retry button's dialog, a Needs you action and the What went wrong panel all render it, so they can't drift apart.
export function RetryForm({ runId, preset, submitLabel, onClose, onLoaded }: Props) {
  const [loaded, setLoaded] = useState<{ form: Form; flow: Flow } | { error: string }>()

  useEffect(() => {
    let live = true
    const rest = Promise.all([api.run(runId), api.runFlow(runId), api.limits(runId)])
    rest.catch(() => {})
    // The server's refusal is the answer when there is one, even if the Run's Flow or limits can't be read.
    api.retryInfo(runId)
      .then(async retry => {
        if (!retry.retryable && retry.needs !== "budget") throw new Error(retry.reason || "the server won't retry this Run")
        const [detail, { flow }, limits] = await rest
        if (!live) return
        const form = retryForm({ retry, events: detail.events, flow, limits, ...(preset && { preset }) })
        const failed = detail.events.findLast(e => e.kind === "node.failed")?.nodeId
        setLoaded({ form, flow })
        onLoaded?.({ failedAt: failed ? nodeIn(flow)(failed) : undefined })
      })
      .catch((err: unknown) => live && setLoaded({ error: err instanceof Error ? err.message : String(err) }))

    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, preset])

  if (!loaded) return <span className="loading loading-spinner loading-sm" aria-label="Reading the Run" />
  if ("error" in loaded) return <p role="alert" className="text-sm text-error">{loaded.error}</p>

  return <Fields runId={runId} form={loaded.form} flow={loaded.flow} submitLabel={submitLabel ?? "Retry Run"} onClose={onClose} />
}

const ROW = "grid grid-cols-[7rem_1fr] items-center gap-3"
const BOX = "input input-sm w-full"

function Fields({ runId, form, flow, submitLabel, onClose }: { runId: string; form: Form; flow: Flow; submitLabel: string; onClose?(): void }) {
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
    onClose?.()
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
          {sending ? <span className="loading loading-spinner loading-xs" aria-hidden /> : <RotateCcw size={14} aria-hidden />}{submitLabel}
        </button>
        {onClose && <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>Cancel</button>}
      </div>
    </form>
  )
}
