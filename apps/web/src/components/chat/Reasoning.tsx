import { useEffect, useRef, useState } from "react"
import { Brain, ChevronRight } from "lucide-react"
import { Markdown } from "../NodeLogView.tsx"
import { TextShimmer } from "./Loader.tsx"
import type { ReasoningProps } from "./types.ts"

export function Reasoning({ text, streaming, label = "Plan" }: ReasoningProps) {
  const [open, setOpen] = useState(streaming)
  const was = useRef(streaming)

  // Follows the stream's start and end only, so the person's own toggle in between is kept.
  useEffect(() => {
    if (was.current !== streaming) setOpen(streaming)
    was.current = streaming
  }, [streaming])

  return (
    <div className="flex flex-col gap-1 text-xs">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1.5 self-start rounded-field opacity-70 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-primary">
        <Brain size={12} aria-hidden />
        {streaming ? <TextShimmer>Thinking…</TextShimmer> : <span>{label}</span>}
        <ChevronRight size={12} aria-hidden className={open ? "rotate-90 motion-safe:transition-transform" : "motion-safe:transition-transform"} />
      </button>
      {open && <div className="border-l-2 border-base-300 pl-3 opacity-80"><Markdown text={text} /></div>}
    </div>
  )
}
