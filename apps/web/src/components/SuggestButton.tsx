import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Check, RotateCcw, Sparkles, X } from "lucide-react"
import { CLAUDE_MODELS, DEFAULT_SUGGEST_MODEL, hasValue, suggestContext, suggestKindOf, type ClaudeModel, type FlowNode } from "@fl0/graph"
import { api } from "../lib/api.ts"
import type { TemplateContext } from "../lib/templateSuggest.ts"

type Value = string | string[]

type Props = {
  // The node's type and the field's key, which decide the rules Claude is given.
  type: FlowNode["type"]
  field: string
  value: Value
  context: TemplateContext
  // Called only on Accept, with the value to put in the field as if it had been typed.
  onAccept(value: Value): void
}

const NOUN: Record<string, string> = { prompt: "prompt", command: "command", script: "script", expression: "expression", rubric: "rubric", question: "question" }

const MODEL_KEY = "fl0.suggest.model"

// The model last used, so the next suggestion starts there; anything no longer on the list falls back to the default.
export function savedModel(): ClaudeModel {
  const saved = typeof localStorage === "undefined" ? null : localStorage.getItem(MODEL_KEY)

  return CLAUDE_MODELS.includes(saved as ClaudeModel) ? (saved as ClaudeModel) : DEFAULT_SUGGEST_MODEL
}

// "claude-sonnet-5-5" reads as "Sonnet 5.5".
export const modelLabel = (id: string) => id.replace(/^claude-/, "").replace(/^(\w)(\w*)-(\d+)(?:-(\d+))?$/, (_, a: string, b: string, major: string, minor?: string) => `${a.toUpperCase()}${b} ${major}${minor ? `.${minor}` : ""}`)

const WIDTH = 352
const GAP = 4
const MARGIN = 8

type State =
  | { at: "ask" }
  | { at: "busy" }
  | { at: "shown"; suggestion: Value }
  | { at: "failed"; error: string }

// A ✨ beside a field's label that asks Claude for its value; the field changes only when the suggestion is accepted.
export function SuggestButton({ type, field, value, context, onAccept }: Props) {
  const kind = suggestKindOf(type, field)
  const [open, setOpen] = useState(false)
  const [instruction, setInstruction] = useState("")
  const [model, setModel] = useState<ClaudeModel>(savedModel)
  const [state, setState] = useState<State>({ at: "ask" })
  const [at, setAt] = useState<{ top: number; left: number }>()
  const button = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const pending = useRef<AbortController>(undefined)
  const id = useId()
  const noun = NOUN[kind ?? ""] ?? "value"
  const filled = hasValue(value)

  function close(refocus = false) {
    pending.current?.abort()
    setOpen(false)
    setState({ at: "ask" })
    if (refocus) button.current?.focus()
  }

  // Placed on the page, not in the inspector, so its scroll box and the window's edges can't cut it off.
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const r = button.current!.getBoundingClientRect()
      const left = Math.max(MARGIN, Math.min(r.left, window.innerWidth - WIDTH - MARGIN))
      const height = pop.current?.offsetHeight ?? 0
      const below = r.bottom + GAP + height <= window.innerHeight - MARGIN
      setAt({ top: below ? r.bottom + GAP : Math.max(MARGIN, r.top - GAP - height), left })
    }
    place()
    window.addEventListener("resize", place)
    window.addEventListener("scroll", place, true)

    return () => {
      window.removeEventListener("resize", place)
      window.removeEventListener("scroll", place, true)
    }
  }, [open, state])

  useEffect(() => {
    if (!open) return
    box.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(true)
    }
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!button.current?.contains(target) && !pop.current?.contains(target)) close()
    }
    document.addEventListener("keydown", onKey)
    document.addEventListener("pointerdown", onDown)

    return () => {
      document.removeEventListener("keydown", onKey)
      document.removeEventListener("pointerdown", onDown)
    }
  }, [open])

  // A suggestion still on its way when the field goes away is dropped.
  useEffect(() => () => pending.current?.abort(), [])

  if (!kind) return null

  async function ask() {
    const controller = new AbortController()
    pending.current?.abort()
    pending.current = controller
    setState({ at: "busy" })
    localStorage.setItem(MODEL_KEY, model)
    try {
      const request = { field: { type, key: field }, instruction, model, value, context: suggestContext(context.flow, context.nodeId, field, context.catalog) }
      const result = await api.suggest(request, controller.signal)
      if (controller.signal.aborted) return
      setState(result.ok ? { at: "shown", suggestion: result.suggestion } : { at: "failed", error: result.error })
    } catch (err) {
      if (controller.signal.aborted) return
      setState({ at: "failed", error: `the server couldn't be reached: ${(err as Error).message}` })
    }
  }

  function cancel() {
    pending.current?.abort()
    setState({ at: "ask" })
  }

  function accept(suggestion: Value) {
    onAccept(suggestion)
    close(true)
  }

  const canAsk = filled || instruction.trim() !== ""

  return (
    <>
      <button
        ref={button}
        type="button"
        className="inline-flex shrink-0 items-center rounded-full text-primary opacity-60 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-primary aria-expanded:opacity-100"
        aria-label={`Suggest a ${noun}`}
        title={`Ask Claude for a ${noun}`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Sparkles size={14} aria-hidden />
      </button>
      {open && createPortal(
        <div
          ref={pop}
          id={id}
          role="dialog"
          aria-label={`Suggest a ${noun}`}
          className="fixed z-50 flex max-h-[calc(100vh-1rem)] w-88 flex-col gap-2 overflow-y-auto rounded-box border border-base-300 bg-base-100 p-3 text-xs font-normal text-base-content shadow-lg"
          style={{ top: at?.top ?? 0, left: at?.left ?? 0, visibility: at ? "visible" : "hidden" }}
        >
          <textarea
            ref={box}
            className="textarea textarea-sm h-16 w-full text-xs"
            aria-label="What you want"
            placeholder={filled ? "How should it change? (optional)" : "What should this node do?"}
            maxLength={2000}
            value={instruction}
            disabled={state.at === "busy"}
            onChange={e => setInstruction(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canAsk) void ask()
            }}
          />
          <div className="flex items-center gap-2">
            <select className="select select-xs min-w-0 flex-1" aria-label="Model" value={model} disabled={state.at === "busy"} onChange={e => setModel(e.target.value as ClaudeModel)}>
              {CLAUDE_MODELS.map(m => <option key={m} value={m}>{modelLabel(m)}</option>)}
            </select>
            {state.at === "busy"
              ? <button type="button" className="btn btn-xs" onClick={cancel}><span className="loading loading-spinner loading-xs" aria-hidden />Cancel</button>
              : <button type="button" className="btn btn-primary btn-xs" disabled={!canAsk} onClick={() => void ask()}><Sparkles size={12} aria-hidden />Suggest</button>}
          </div>
          {state.at === "busy" && <p className="sr-only" role="status">Asking Claude…</p>}
          {state.at === "failed" && <p className="whitespace-normal text-error" role="alert">{state.error}</p>}
          {state.at === "shown" && (
            <>
              <Preview value={state.suggestion} />
              <div className="flex justify-end gap-1">
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => setState({ at: "ask" })}><X size={12} aria-hidden />Discard</button>
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => void ask()}><RotateCcw size={12} aria-hidden />Try again</button>
                <button type="button" className="btn btn-primary btn-xs" onClick={() => accept(state.suggestion)}><Check size={12} aria-hidden />Accept</button>
              </div>
            </>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}

// A command shows one argument per line, numbered as the command editor numbers them.
function Preview({ value }: { value: Value }) {
  if (Array.isArray(value)) {
    return (
      <ol className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-field bg-base-200 p-2 font-mono" aria-label="Suggestion">
        {value.map((part, i) => (
          <li key={i} className="flex gap-2"><span className="w-4 shrink-0 text-right opacity-40">{i}</span><span className="whitespace-pre-wrap wrap-anywhere">{part}</span></li>
        ))}
      </ol>
    )
  }

  return <pre className="max-h-64 overflow-y-auto rounded-field bg-base-200 p-2 font-mono whitespace-pre-wrap wrap-anywhere" aria-label="Suggestion">{value}</pre>
}
