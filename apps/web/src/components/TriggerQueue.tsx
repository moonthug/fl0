import { useCallback, useEffect, useState } from "react"
import { api, type QueueAnswer, type QueueHold, type QueuedTicket } from "../lib/api.ts"

// The tickets a queue trigger will take next and the ones it holds, read when the panel opens and on ↻, never polled.
export function TriggerQueue({ flowId, nodeId }: { flowId: string; nodeId: string }) {
  const [answer, setAnswer] = useState<QueueAnswer | null>(null)
  const [loading, setLoading] = useState(false)

  const read = useCallback(async (live: () => boolean = () => true) => {
    setLoading(true)
    // A Flow the server hasn't saved, or a server that's away, has no queue to show.
    const next = await Promise.resolve().then(() => api.flowQueue(flowId, nodeId)).catch((): QueueAnswer => ({ queue: null }))
    if (!live()) return
    setAnswer(next)
    setLoading(false)
  }, [flowId, nodeId])

  useEffect(() => {
    let live = true
    setAnswer(null)
    void read(() => live)
    return () => { live = false }
  }, [read])

  if (!answer || ("queue" in answer && !answer.queue)) return null

  return (
    <section className="mt-4 rounded-box border border-base-300 bg-base-100 p-3 text-sm" aria-label="Ticket queue">
      <header className="flex items-center justify-between">
        <h3 className="font-semibold">⚡ Ticket queue</h3>
        <button type="button" className="btn btn-ghost btn-xs" aria-label="Refresh queue" title="Refresh queue" disabled={loading} onClick={() => void read()}>↻</button>
      </header>
      {"error" in answer
        ? <p role="status" className="mt-2 truncate text-warning" title={answer.error}>⚠ board unread</p>
        : <Lists ready={answer.queue!.ready} skipped={answer.queue!.skipped} />}
    </section>
  )
}

function Lists({ ready, skipped }: { ready: QueuedTicket[]; skipped: (QueuedTicket & { hold: QueueHold })[] }) {
  return (
    <>
      {ready.length > 0 && (
        <>
          <h4 className="mt-2 text-xs font-semibold uppercase opacity-60">Next</h4>
          <ol aria-label="Next" className="mt-1 flex flex-col gap-1">
            {ready.map((t, i) => (
              <li key={t.key} className="flex min-w-0 items-center gap-2">
                <span className="w-4 shrink-0 text-right opacity-60">{i + 1}</span>
                <Key ticket={t} />
                <span className="min-w-0 flex-1 truncate" title={t.title}>{t.title}</span>
                {t.stacksOn && (
                  <span className="badge badge-sm badge-info badge-outline shrink-0 gap-1" title={`Stacks on ${t.stacksOn.key}'s PR #${t.stacksOn.pr}`}>
                    <span>⤴</span> <Link href={t.stacksOn.url}>{t.stacksOn.key}</Link> <Link href={t.stacksOn.prUrl}>{`#${t.stacksOn.pr}`}</Link>
                  </span>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
      {skipped.length > 0 && (
        <>
          <h4 className="mt-2 text-xs font-semibold uppercase opacity-60">Held</h4>
          <ul aria-label="Held" className="mt-1 flex flex-col gap-1">
            {skipped.map(t => (
              <li key={t.key} className="flex min-w-0 items-center gap-2" title={t.title}>
                <span className="w-4 shrink-0 text-right" aria-label="held">🔒</span>
                <Key ticket={t} />
                <Hold hold={t.hold} />
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}

function Hold({ hold }: { hold: QueueHold }) {
  if (hold.kind === "label") return <span className="badge badge-ghost badge-sm">{hold.label}</span>
  // The adapter gives no blockers when it couldn't read them.
  if (!hold.by.length) return <span className="truncate opacity-60">board unread</span>

  return (
    <span className="min-w-0 truncate opacity-60">
      by {hold.by.map((b, i) => <span key={b.key}>{i > 0 && ", "}<Link href={b.url}>{b.key}</Link></span>)}
    </span>
  )
}

function Key({ ticket }: { ticket: QueuedTicket }) {
  return <span className="shrink-0 font-mono text-xs"><Link href={ticket.url}>{ticket.key}</Link></span>
}

function Link({ href, children }: { href?: string; children: string }) {
  return href ? <a href={href} target="_blank" rel="noreferrer" className="link">{children}</a> : <>{children}</>
}
