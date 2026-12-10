import { useEffect, useRef, useState } from "react"
import { api } from "../lib/api.ts"
import { alsoAskedOn, pendingQuestions, type Question, type RunEventLite } from "../lib/questions.ts"

// How often to look for runs started since, from the canvas, the CLI or a watch.
const POLL_MS = 5000

const socketUrl = (runId: string) => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/runs/${runId}`

// Human nodes' questions from every unfinished run: a toast for each, and a modal to answer it in.
export function HumanQuestions() {
  const [events, setEvents] = useState<Record<string, RunEventLite[]>>({})
  const [open, setOpen] = useState<Question>()
  const [text, setText] = useState("")
  const [error, setError] = useState<string>()
  const [sending, setSending] = useState(false)
  const sockets = useRef(new Map<string, WebSocket>())
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const open = sockets.current
    const watch = (runId: string) => {
      if (open.has(runId)) return
      const ws = new WebSocket(socketUrl(runId))
      open.set(runId, ws)
      // The socket replays the run's events first, so a reconnect starts its list afresh.
      setEvents(prev => ({ ...prev, [runId]: [] }))
      ws.onmessage = m => setEvents(prev => ({ ...prev, [runId]: [...(prev[runId] ?? []), JSON.parse(m.data as string) as RunEventLite] }))
      ws.onclose = () => open.delete(runId)
    }
    const poll = () =>
      api.runs()
        .then(runs => runs.filter(r => r.status === "running" || r.status === "waiting").forEach(r => watch(r.id)))
        // A server without an engine has no runs to ask about.
        .catch(() => {})

    poll()
    const timer = setInterval(poll, POLL_MS)

    return () => {
      clearInterval(timer)
      open.forEach(ws => ws.close())
      open.clear()
    }
  }, [])

  const questions = pendingQuestions(events)
  const asked = open && questions.find(q => q.runId === open.runId && q.nodeId === open.nodeId)

  // Answered elsewhere or timed out: the modal closes with its question.
  useEffect(() => {
    if (open && !asked) setOpen(undefined)
  }, [open, asked])

  useEffect(() => {
    if (open) dialog.current?.showModal()
    else dialog.current?.close()
  }, [open])

  const ask = (q: Question) => {
    setText("")
    setError(undefined)
    setOpen(q)
  }

  const submit = async () => {
    if (!open || !text.trim()) return
    setSending(true)
    const result = await api.answer(open.runId, open.nodeId, text).catch((err: Error) => ({ ok: false as const, error: err.message }))
    setSending(false)
    if (result.ok) setOpen(undefined)
    else setError(result.error)
  }

  return (
    <>
      {questions.length > 0 && (
        <div className="toast toast-end toast-bottom z-20">
          {questions.map(q => (
            <button key={`${q.runId}/${q.nodeId}`} type="button" className="alert alert-warning cursor-pointer text-left" onClick={() => ask(q)}>
              <span>
                <span className="block text-xs opacity-70">{q.nodeId} asks</span>
                <span className="block font-semibold">{q.question}</span>
                {alsoAskedOn(q).length > 0 && <span className="block text-xs opacity-70">Also asked on: {alsoAskedOn(q).join(", ")}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
      <dialog ref={dialog} className="modal" onClose={() => setOpen(undefined)} aria-label="Answer a question">
        <div className="modal-box">
          <p className="text-xs opacity-70">{open?.nodeId} asks, until {open && new Date(open.until).toLocaleString()}</p>
          <h3 className="mt-1 text-lg font-semibold whitespace-pre-wrap">{open?.question}</h3>
          <textarea
            className="textarea mt-3 w-full"
            rows={4}
            value={text}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit() }}
            placeholder="Your answer"
            autoFocus
          />
          {error && <p className="mt-2 text-sm text-error">{error}</p>}
          <div className="modal-action">
            <button type="button" className="btn btn-ghost" onClick={() => setOpen(undefined)}>Later</button>
            <button type="button" className="btn btn-primary" disabled={sending || !text.trim()} onClick={() => void submit()}>Submit</button>
          </div>
        </div>
        <form method="dialog" className="modal-backdrop"><button type="submit">close</button></form>
      </dialog>
    </>
  )
}
