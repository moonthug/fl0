import { useEffect, useState } from "react"
import { api, type QueueAnswer, type QueueHold, type QueuedTicket } from "../lib/api.ts"
import { formatRoute } from "../lib/route.ts"

// The Flow's queue as its trigger would take it, read when the Flow is picked; nothing for a Flow no queue starts.
export function FlowQueue({ flowId }: { flowId: string }) {
  const [read, setRead] = useState<{ flowId: string; answer: QueueAnswer }>()

  useEffect(() => {
    let live = true
    api.flowQueue(flowId)
      .then(answer => live && setRead({ flowId, answer }))
      .catch((err: Error) => live && setRead({ flowId, answer: { error: err.message } }))

    return () => { live = false }
  }, [flowId])

  return read?.flowId === flowId ? <QueueList flowId={flowId} answer={read.answer} /> : null
}

// Where a ticket's key leads: its page on the board, else its Logs in fl0.
const hrefOf = (flowId: string, ticket: { key: string; url?: string }) => ticket.url ?? formatRoute({ page: "runs", filter: { flow: flowId, q: ticket.key } })

function TicketKey({ flowId, ticket }: { flowId: string; ticket: { key: string; url?: string } }) {
  return <a className="link link-hover font-mono" href={hrefOf(flowId, ticket)} {...(ticket.url && { target: "_blank", rel: "noreferrer" })}>{ticket.key}</a>
}

function Hold({ flowId, hold }: { flowId: string; hold: QueueHold }) {
  if (hold.kind === "label") return <span className="badge badge-sm badge-neutral">{hold.label}</span>

  return (
    <span className="badge badge-sm badge-warning gap-1">
      blocked by
      {hold.by.map(b => <TicketKey key={b.key} flowId={flowId} ticket={b} />)}
    </span>
  )
}

// A ready ticket built on its blocker's open PR, in place of the lock it would wear while it waited.
function StacksOn({ flowId, ticket, on }: { flowId: string; ticket: QueuedTicket; on: NonNullable<QueuedTicket["stacksOn"]> }) {
  const why = `${on.key} is in review with PR #${on.pr}, so ${ticket.key} will be built on fl0/${on.key.toLowerCase()} and its PR will target it.`

  return (
    <span className="badge badge-sm badge-info badge-outline ml-auto shrink-0 gap-1" title={why}>
      ⤴ stacks on
      <TicketKey flowId={flowId} ticket={on} />
    </span>
  )
}

export function QueueList({ flowId, answer }: { flowId: string; answer: QueueAnswer }) {
  if ("queue" in answer && answer.queue === null) return null
  const queue = "queue" in answer ? answer.queue : undefined
  const empty = queue && !queue.ready.length && !queue.skipped.length

  return (
    <section aria-label="Up next" className="mb-3.5 rounded-box border border-base-300 px-3 py-2 text-[13px]">
      <h3 className="mb-1 text-xs font-semibold text-base-content/60 uppercase">Up next</h3>
      {"error" in answer && <p className="text-error">{answer.error}</p>}
      {empty && <p className="text-base-content/50">Queue empty</p>}
      {queue && (
        <ol>
          {queue.ready.map((t, n) => (
            <li key={t.key} className="flex items-center gap-2 py-0.5">
              <span className="w-4 text-right text-base-content/50 tabular-nums">{n + 1}</span>
              <TicketKey flowId={flowId} ticket={t} />
              <span className="truncate">{t.title}</span>
              {t.stacksOn && <StacksOn flowId={flowId} ticket={t} on={t.stacksOn} />}
            </li>
          ))}
          {queue.skipped.map(t => (
            <li key={t.key} className="flex items-center gap-2 py-0.5 text-base-content/70">
              <span className="w-4 text-right" title={t.hold.kind === "blocked" ? "blocked" : "held by a label"}>{t.hold.kind === "blocked" ? "🔒" : "⏸"}</span>
              <TicketKey flowId={flowId} ticket={t} />
              <span className="truncate">{t.title}</span>
              <Hold flowId={flowId} hold={t.hold} />
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
