import { useEffect, useRef, type ReactNode } from "react"
import { Hand, Maximize2, Minimize2, Minus } from "lucide-react"
import type { HumanAnswer } from "@fl0/graph"
import { alsoAskedOn, splitSubject, type Question } from "../lib/questions.ts"
import { nodeLink } from "../lib/route.ts"
import { Message, PromptInput } from "./chat/index.ts"
import { QuestionTitle, TimeLeft, type QuestionContext } from "./QuestionChip.tsx"
import { QuestionAnswer } from "./QuestionAnswer.tsx"

type Props = {
  q: Question
  id: string
  context: QuestionContext
  now: number
  maximised: boolean
  // What led to the question, when the Run's events say.
  ledTo?: string
  text: string
  onText: (text: string) => void
  values: Record<string, string>
  onValue: (name: string, value: string) => void
  onSend: (answer: HumanAnswer) => void
  sending: boolean
  error?: string
  onMinimise: () => void
  onMaximise: () => void
  onRestore: () => void
  // Set by "Something else…", so the prompt is focused once it has rendered.
  focusPrompt: boolean
  onFocused: () => void
}

// An open question: a window in the dock's row, or maximised over a dimmed page.
export function QuestionWindow(p: Props) {
  const { q, id, context, now, maximised } = p
  const prompt = useRef<HTMLTextAreaElement>(null)
  const { key, title } = splitSubject(context.subject)
  const others = alsoAskedOn(q)
  const withPrompt = maximised || !q.options

  useEffect(() => {
    if (!p.focusPrompt || !prompt.current) return
    prompt.current.focus()
    p.onFocused()
  })

  useEffect(() => {
    if (!maximised) return
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") p.onRestore() }
    document.addEventListener("keydown", onKey)

    return () => document.removeEventListener("keydown", onKey)
  }, [maximised, p.onRestore])

  const somethingElse = () => {
    if (!maximised) p.onMaximise()
  }

  const card = (
    <div role="dialog" aria-label={context.label} aria-modal={maximised || undefined} className={maximised ? "card w-[46rem] max-w-[95vw] border border-warning/60 bg-base-100 shadow-xl" : "card w-96 border border-warning/60 bg-base-100 shadow-xl"}>
      <div className="flex items-center gap-2 border-b border-base-300 px-3 py-2">
        <Hand size={16} aria-hidden className="shrink-0 text-warning" />
        <span className="min-w-0 flex-1"><QuestionTitle context={context} /></span>
        <TimeLeft q={q} now={now} />
        <button type="button" aria-label="Minimise" title="Minimise" className="btn btn-ghost btn-xs btn-square" onClick={p.onMinimise}><Minus size={14} aria-hidden /></button>
        {maximised
          ? <button type="button" aria-label="Restore" title="Restore (Esc)" className="btn btn-ghost btn-xs btn-square" onClick={p.onRestore}><Minimize2 size={14} aria-hidden /></button>
          : <button type="button" aria-label="Maximise" title="Maximise" className="btn btn-ghost btn-xs btn-square" onClick={p.onMaximise}><Maximize2 size={14} aria-hidden /></button>}
      </div>
      <div className="flex flex-col gap-3 p-3">
        {maximised && (title || others.length > 0) && (
          <div className="flex items-baseline gap-2">
            {key && <span className="font-mono text-xs opacity-70">{key}</span>}
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</span>
            {others.map(c => <span key={c} className="badge badge-sm badge-ghost">also asked on {c}</span>)}
          </div>
        )}
        {maximised && p.ledTo && (
          <section aria-label="What led to the question" className="max-h-64 overflow-y-auto text-sm">
            <Message from="assistant" text={p.ledTo} />
          </section>
        )}
        <QuestionAnswer q={q} id={id} values={p.values} onValue={p.onValue} onSend={p.onSend} sending={p.sending} promptRef={prompt} onSomethingElse={somethingElse} />
        {withPrompt && (
          <PromptInput
            value={p.text}
            onChange={p.onText}
            onSubmit={() => p.onSend(p.text)}
            working={p.sending}
            inputRef={prompt}
            label="Your answer"
            placeholder={q.options ? "Or answer in your own words…" : "Your answer…"}
          />
        )}
        {p.error && <p className="text-sm text-error">{p.error}</p>}
        <a href={nodeLink(q.runId, q.nodeId)} className="link link-hover self-start text-sm opacity-80">Open the Run ↗</a>
      </div>
    </div>
  )

  return maximised ? <Overlay onClose={p.onRestore}>{card}</Overlay> : card
}

// The dimmed page behind a maximised question; a click on it restores the window.
function Overlay({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-black/40" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      {children}
    </div>
  )
}
