import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Info } from "lucide-react"
import { parseHelp } from "../lib/helpText.ts"

type Props = {
  // What the field is called, for the button's "About …" name.
  label: string
  text?: string
}

// w-80: wide enough for a line of code, narrow enough to sit beside the 24rem inspector.
const WIDTH = 320
const GAP = 4
const MARGIN = 8

// A quiet icon beside a field's label whose popover says what the field does; nothing at all when there is no text.
export function InfoTip({ label, text }: Props) {
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<{ top: number; left: number }>()
  const button = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const id = useId()

  // Placed on the page, not in the inspector, so its scroll box and the window's right edge can't cut it off.
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const r = button.current!.getBoundingClientRect()
      const left = Math.max(MARGIN, Math.min(r.left, window.innerWidth - WIDTH - MARGIN))
      const height = pop.current?.offsetHeight ?? 0
      // Above the icon when it would run off the bottom of the window.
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
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      // Focus stays where it was: moving it back to the button would open the popover again.
      if (e.key === "Escape") setOpen(false)
    }
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!button.current?.contains(target) && !pop.current?.contains(target)) setOpen(false)
    }
    document.addEventListener("keydown", onKey)
    document.addEventListener("pointerdown", onDown)

    return () => {
      document.removeEventListener("keydown", onKey)
      document.removeEventListener("pointerdown", onDown)
    }
  }, [open])

  if (!text) return null

  return (
    <>
      <button
        ref={button}
        type="button"
        className="inline-flex shrink-0 cursor-help items-center rounded-full opacity-40 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-primary aria-expanded:opacity-100"
        aria-label={`About ${label}`}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        // A mouse click toggles; keeping focus off the button stops focus from opening it first.
        onMouseDown={e => e.preventDefault()}
        onClick={() => setOpen(o => !o)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      >
        <Info size={14} aria-hidden />
      </button>
      {open && <Popover id={id} at={at} ref={pop}><HelpText text={text} /></Popover>}
    </>
  )
}

function Popover({ id, at, ref, children }: { id: string; at?: { top: number; left: number }; ref: React.Ref<HTMLDivElement>; children: ReactNode }) {
  return createPortal(
    <div
      ref={ref}
      id={id}
      role="tooltip"
      className="fixed z-50 flex max-h-[calc(100vh-1rem)] w-80 flex-col gap-2 overflow-y-auto rounded-box border border-base-300 bg-base-100 p-3 text-xs font-normal leading-relaxed whitespace-normal text-base-content shadow-lg"
      style={{ top: at?.top ?? 0, left: at?.left ?? 0, visibility: at ? "visible" : "hidden" }}
    >
      {children}
    </div>,
    document.body,
  )
}

// Paragraphs and line breaks as written, and `code` in the mono font; React escapes the text, so {{…}} and <…> show as typed.
export function HelpText({ text }: { text: string }) {
  return parseHelp(text).map((lines, p) => (
    <p key={p}>
      {lines.map((spans, l) => (
        <span key={l} className="block">
          {spans.map((span, i) => span.code
            ? <code key={i} className="rounded bg-base-200 px-1 py-px font-mono text-[0.6875rem] wrap-anywhere [box-decoration-break:clone]">{span.text}</code>
            : <span key={i}>{span.text}</span>)}
        </span>
      ))}
    </p>
  ))
}
