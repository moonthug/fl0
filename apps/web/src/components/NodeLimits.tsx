import { CircleAlert } from "lucide-react"
import { useEffect, useState } from "react"
import { api, type NodeLimitValues, type NodeLimitsInForce } from "../lib/api.ts"
import { nodeAttempts, nodeSpentUsd, passAttempts } from "../lib/runLog.ts"
import { useRun } from "../lib/useRun.ts"
import { limitsVersion, usd, useLimits } from "../lib/useLimits.ts"
import { NOT_APPLIED, usePendingLimit } from "../lib/usePendingLimit.ts"
import { SpendMeter } from "./SpendMeter.tsx"

type Props = {
  runId: string
  nodeId: string
  limits: NodeLimitsInForce
  // What the Node's current attempt has spent, as its budget caps each attempt, and how many attempts it has made.
  spentUsd: number
  // Over every attempt; the budget caps each attempt, so it is shown but not checked against.
  totalUsd: number
  attemptsUsed: number
  // A finished Run shows its limits but can't change them; that is part of Retry.
  finished: boolean
  onChanged(): void
}

const QUEUED = "waiting for the process driving the Run"
// Marks drawn for attempts at most: any positive limit is allowed, and the label carries the real count.
const MARKS = 20

type Problem = { field: "budget" | "attempts"; message: string }

// Why the Node's new limits can't be applied, and which field, checked before anything is posted.
function problemOf(budget: number | undefined, attempts: number | undefined, spentUsd: number, attemptsUsed: number): Problem | undefined {
  if (budget !== undefined && (!Number.isFinite(budget) || budget <= 0)) return { field: "budget", message: "Give the budget as a positive number of dollars" }
  if (budget !== undefined && budget < spentUsd) return { field: "budget", message: `Can't be below the ${usd(spentUsd)} this attempt has spent` }
  if (attempts !== undefined && (!Number.isInteger(attempts) || attempts < 1)) return { field: "attempts", message: "Give attempts as a whole number of 1 or more" }
  if (attempts !== undefined && attempts < attemptsUsed) return { field: "attempts", message: `Can't be below the ${attemptsUsed} attempts already made` }
}

const matches = (limits: NodeLimitValues, want: NodeLimitValues) =>
  (want.budgetUsd === undefined || limits.budgetUsd === want.budgetUsd) && (want.maxAttempts === undefined || limits.maxAttempts === want.maxAttempts)

// A picked Node's budget and attempts in this Run, each editable while the Run goes, with the Flow's value struck through when overridden.
export function NodeLimits({ runId, nodeId, limits, spentUsd, totalUsd, attemptsUsed, finished, onChanged }: Props) {
  const [budgetText, setBudgetText] = useState(limits.budgetUsd === undefined ? "" : String(limits.budgetUsd))
  const [attemptsText, setAttemptsText] = useState(limits.maxAttempts === undefined ? "" : String(limits.maxAttempts))
  const { pending, notApplied, queue, dismiss } = usePendingLimit<NodeLimitValues>(`${limits.budgetUsd}:${limits.maxAttempts}`, want => matches(limits, want))
  const [sending, setSending] = useState(false)
  const [refused, setRefused] = useState<string>()

  // The limits read again replace what is typed, once nothing is waiting to show.
  useEffect(() => {
    if (pending) return
    setBudgetText(limits.budgetUsd === undefined ? "" : String(limits.budgetUsd))
    setAttemptsText(limits.maxAttempts === undefined ? "" : String(limits.maxAttempts))
  }, [limits.budgetUsd, limits.maxAttempts, pending])

  const hasBudget = limits.budgetUsd !== undefined
  const hasAttempts = limits.maxAttempts !== undefined
  const budget = hasBudget ? Number(budgetText) : undefined
  const attempts = hasAttempts ? Number(attemptsText) : undefined
  // Only a value being changed is checked: one already below what is spent is why a person raises it.
  const problem = problemOf(budget === limits.budgetUsd ? undefined : budget, attempts === limits.maxAttempts ? undefined : attempts, spentUsd, attemptsUsed)
  const reason = problem?.message ?? refused ?? (notApplied ? NOT_APPLIED : undefined)
  const change: NodeLimitValues = {
    ...(budget !== undefined && budget !== limits.budgetUsd && { budgetUsd: budget }),
    ...(attempts !== undefined && attempts !== limits.maxAttempts && { maxAttempts: attempts }),
  }
  const budgetChanged = hasBudget && limits.budgetUsd !== limits.flow.budgetUsd
  const attemptsChanged = hasAttempts && limits.maxAttempts !== limits.flow.maxAttempts
  const overridden = budgetChanged || attemptsChanged

  const apply = async (values: NodeLimitValues) => {
    setSending(true)
    setRefused(undefined)
    dismiss()
    const result = await api.setLimits(runId, { nodes: { [nodeId]: values } }).catch((err: unknown) => ({ kind: "refused" as const, reason: err instanceof Error ? err.message : String(err) }))
    setSending(false)
    if (result.kind === "refused") return setRefused(result.reason)
    if (result.kind === "queued") queue(values)
    onChanged()
  }
  const toFlow: NodeLimitValues = {
    ...(budgetChanged && limits.flow.budgetUsd !== undefined && { budgetUsd: limits.flow.budgetUsd }),
    ...(attemptsChanged && limits.flow.maxAttempts !== undefined && { maxAttempts: limits.flow.maxAttempts }),
  }

  if (!hasBudget && !hasAttempts) return null

  return (
    <section className="flex flex-col gap-3 rounded-box border border-base-300 bg-base-100 p-4 text-sm" aria-label="Limits">
      <div className="flex items-center gap-2">
        <h3 className="font-semibold">Limits</h3>
        {overridden && <span className="badge badge-primary badge-soft badge-sm">this Run</span>}
        {pending && (
          <span role="status" className="ml-auto flex items-center gap-1 text-xs text-warning">
            <span className="loading loading-spinner loading-xs" aria-hidden />{QUEUED}
          </span>
        )}
      </div>

      {hasBudget && (
        <div className="flex flex-col gap-1">
          <span className="font-medium">Node budget</span>
          <div className="flex items-center gap-2">
            {finished
              ? <span className="flex-1">{usd(limits.budgetUsd!)} <FlowValue shown={budgetChanged} value={limits.flow.budgetUsd === undefined ? "none" : usd(limits.flow.budgetUsd)} /></span>
              : (
                <label className={problem?.field === "budget" ? "input input-sm input-error flex-1" : "input input-sm flex-1"}>
                  <span className="opacity-60">$</span>
                  <input type="number" min={0} step="0.01" className="grow" aria-label="Node budget" value={budgetText} onChange={e => { setBudgetText(e.target.value); setRefused(undefined); dismiss() }} />
                  <FlowValue shown={budgetChanged} value={limits.flow.budgetUsd === undefined ? "none" : usd(limits.flow.budgetUsd)} />
                </label>
              )}
            <span className="shrink-0 font-mono text-xs"><b>{usd(spentUsd)}</b> this attempt{totalUsd !== spentUsd && <span className="opacity-60"> · {usd(totalUsd)} in all</span>}</span>
          </div>
          <SpendMeter spentUsd={spentUsd} limitUsd={limits.budgetUsd!} flowUsd={budgetChanged ? limits.flow.budgetUsd : undefined} size="row" />
        </div>
      )}

      {hasAttempts && (
        <div className="flex flex-col gap-1">
          <span className="font-medium">Attempts</span>
          <div className="flex items-center gap-2">
            {finished
              ? <span className="flex-1">{limits.maxAttempts} <FlowValue shown={attemptsChanged} value={String(limits.flow.maxAttempts ?? "none")} /></span>
              : (
                <label className={problem?.field === "attempts" ? "input input-sm input-error flex-1" : "input input-sm flex-1"}>
                  <input type="number" min={1} step="1" className="grow" aria-label="Attempts" value={attemptsText} onChange={e => { setAttemptsText(e.target.value); setRefused(undefined); dismiss() }} />
                  <FlowValue shown={attemptsChanged} value={String(limits.flow.maxAttempts ?? "none")} />
                </label>
              )}
            <span className="shrink-0 font-mono text-xs">attempt {attemptsUsed} of {limits.maxAttempts}</span>
          </div>
          <div className="flex gap-1" aria-hidden>
            {Array.from({ length: Math.min(limits.maxAttempts!, MARKS) }, (_, i) => (
              <span key={i} className={i < attemptsUsed - 1 ? "h-1 w-4 rounded-full bg-error" : i === attemptsUsed - 1 ? "h-1 w-4 rounded-full bg-base-content" : "h-1 w-4 rounded-full bg-base-300"} />
            ))}
          </div>
        </div>
      )}

      {reason && <p role="alert" className="flex items-center gap-1 text-xs text-error"><CircleAlert size={12} aria-hidden />{reason}</p>}

      {!finished && (
        <div className="flex items-center gap-2">
          <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(problem) || sending || Boolean(pending) || !Object.keys(change).length} onClick={() => void apply(change)}>Apply to this Run</button>
          {overridden && Object.keys(toFlow).length > 0 && <button type="button" className="btn btn-ghost btn-sm" disabled={sending || Boolean(pending)} onClick={() => void apply(toFlow)}>Reset to Flow</button>}
        </div>
      )}
      {pending && <p className="text-xs opacity-70">Queued: the process driving this Run applies it when it next looks. It shows here once the Run's events have it.</p>}
    </section>
  )
}

// The Flow's own value, struck through, beside one changed for this Run.
function FlowValue({ shown, value }: { shown: boolean; value: string }) {
  if (!shown) return null

  return <span className="flex shrink-0 items-center gap-1 text-xs opacity-60"><s className="line-through">{value}</s>Flow</span>
}

// A Node's limits in a Run, following the Run's events itself so a queued change stops showing as pending once applied.
export function NodeRunLimits({ runId, nodeId, finished }: { runId: string; nodeId: string; finished: boolean }) {
  const { events } = useRun(runId)
  // The status it was opened with goes stale once the Run finishes while it is open.
  const ended = finished || events.some(e => e.kind === "run.finished")
  const { limits, refresh } = useLimits(runId, limitsVersion(events))
  const mine = limits?.nodes[nodeId]
  if (!mine) return null

  const attempts = nodeAttempts(events, nodeId)

  return <NodeLimits key={`${runId}:${nodeId}`} runId={runId} nodeId={nodeId} limits={mine} spentUsd={attempts.at(-1)?.costUsd ?? 0} totalUsd={nodeSpentUsd(events, nodeId)} attemptsUsed={passAttempts(events, nodeId)} finished={ended} onChanged={refresh} />
}
