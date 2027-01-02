import { CircleUser, CircleX, ExternalLink, RotateCcw, X } from "lucide-react"
import { useState } from "react"
import { actionsFor, type Action, type NeedsYouItem } from "../lib/needsYou.ts"
import { timeAgo } from "../lib/runList.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { RetryDialog } from "./RetryButton.tsx"

type Props = {
  items: NeedsYouItem[]
  now: number
  onSelect(runId: string): void
  onDismiss(runId: string, finishedAt?: string): Promise<void>
}

// Pinned above In progress: failed Runs nobody dismissed and Runs waiting on a person; not there when empty.
export function NeedsYouSection({ items, now, onSelect, onDismiss }: Props) {
  if (!items.length) return null

  return (
    <section aria-label="Needs you" className="mb-2">
      <h2 className="flex items-center gap-2 px-2 py-1 text-xs font-semibold uppercase text-error">
        Needs you <span className="badge badge-xs badge-error">{items.length}</span>
      </h2>
      <ul className="flex flex-col gap-1">
        {items.map(item => <Row key={item.runId} item={item} now={now} onSelect={onSelect} onDismiss={onDismiss} />)}
      </ul>
    </section>
  )
}

function Row({ item, now, onSelect, onDismiss }: { item: NeedsYouItem; now: number; onSelect(runId: string): void; onDismiss(runId: string, finishedAt?: string): Promise<void> }) {
  const [retrying, setRetrying] = useState<Extract<Action, { kind: "retry" }>>()
  const [error, setError] = useState<string>()
  // Named as the Runs list names it: its subject, else its Flow, and only then its id.
  const title = item.subject ?? item.flowName ?? `Run ${item.runId.slice(0, 8)}`
  const Icon = item.kind === "waiting" ? CircleUser : CircleX
  const { main, also } = item.kind === "failed" ? actionsFor(item.cause ?? "other", Boolean(item.pr)) : { main: undefined, also: [] }
  const act = (a: Action) => {
    if (a.kind === "retry") return setRetrying(a)
    if (a.kind === "open-pr" && item.pr) return void window.open(item.pr, "_blank", "noopener")
    if (a.kind === "dismiss") {
      setError(undefined)
      onDismiss(item.runId, item.finishedAt).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
    }
  }
  const button = (a: Action, primary: boolean) => {
    const cls = primary ? "btn btn-xs btn-primary" : a.kind === "dismiss" ? "btn btn-xs btn-ghost" : "btn btn-xs btn-soft"
    const icon = a.kind === "retry" ? <RotateCcw size={12} aria-hidden /> : a.kind === "open-pr" ? <ExternalLink size={12} aria-hidden /> : <X size={12} aria-hidden />

    return <button key={a.label} type="button" className={cls} onClick={e => (e.stopPropagation(), act(a))}>{icon}{a.label}</button>
  }
  const summary = { id: item.runId, flowId: item.flowId, subject: item.subject, status: "failed" } as RunSummary

  return (
    <li className="rounded-box border border-error/30 bg-error/5 p-2">
      <div className="flex min-w-0 cursor-pointer items-center gap-2" onClick={() => onSelect(item.runId)}>
        <Icon size={16} className={item.kind === "waiting" ? "shrink-0 text-warning" : "shrink-0 text-error"} aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
        <span className="shrink-0 text-xs text-base-content/60">{timeAgo(item.at, now)}</span>
      </div>
      {/* A question is answered in its Run, which a click opens, so the list stays short. */}
      {item.kind === "failed" && (
        <>
          <p className="truncate pl-6 text-xs text-base-content/70">{item.causeText}</p>
          <div className="flex flex-wrap gap-1 pl-6 pt-1">
            {main && button(main, true)}
            {also.map(a => button(a, false))}
          </div>
        </>
      )}
      {error && <p role="alert" className="pl-6 pt-1 text-xs text-error">{error}</p>}
      {retrying && <RetryDialog run={summary} preset={retrying.preset} title={retrying.label} submitLabel={retrying.label} onClose={() => setRetrying(undefined)} />}
    </li>
  )
}
