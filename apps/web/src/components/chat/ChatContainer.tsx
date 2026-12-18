import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ArrowDown } from "lucide-react"
import type { ChatContainerProps } from "./types.ts"

// Within this many pixels of the end counts as at the bottom, so a stray pixel of rounding never unsticks it.
const THRESHOLD = 40

export function ChatContainer({ children, label = "Conversation", className }: ChatContainerProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  const [away, setAway] = useState(false)

  function toBottom() {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }

  function onScroll() {
    const el = scroller.current!
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= THRESHOLD
    stuck.current = atBottom
    setAway(!atBottom)
  }

  // Every render may have added content; follow it only if the person was already at the bottom.
  useLayoutEffect(() => {
    if (stuck.current) toBottom()
  })

  // Content also grows without a render here, such as a step's detail opening or text streaming into a child.
  useEffect(() => {
    if (typeof ResizeObserver === "undefined" || !content.current) return
    const observer = new ResizeObserver(() => {
      if (stuck.current) toBottom()
    })
    observer.observe(content.current)

    return () => observer.disconnect()
  }, [])

  function jump() {
    stuck.current = true
    setAway(false)
    toBottom()
  }

  return (
    <div className={className ? `relative min-h-0 ${className}` : "relative min-h-0"}>
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto motion-safe:scroll-smooth" data-chat-scroller>
        <div ref={content} role="log" aria-live="polite" aria-label={label} className="flex flex-col gap-3 p-3">
          {children}
        </div>
      </div>
      {away && (
        <button type="button" onClick={jump} aria-label="Scroll to latest" title="Scroll to latest" className="btn btn-circle btn-xs absolute bottom-2 left-1/2 -translate-x-1/2 border-base-300 bg-base-200 shadow-sm">
          <ArrowDown size={12} aria-hidden />
        </button>
      )}
    </div>
  )
}
