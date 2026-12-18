import { LoaderCircle } from "lucide-react"
import type { LoaderProps, TextShimmerProps } from "./types.ts"

// React hoists and dedupes this by href, so the keyframes live with the component rather than in the theme's CSS.
const KEYFRAMES = "@keyframes chat-shimmer { from { background-position: 100% 0 } to { background-position: -100% 0 } }"

export function TextShimmer({ children, className }: TextShimmerProps) {
  return (
    <>
      <style href="fl0-chat-shimmer" precedence="default">{KEYFRAMES}</style>
      <span className={className ? `bg-linear-to-r from-base-content/40 via-base-content to-base-content/40 bg-size-[200%_100%] bg-clip-text text-transparent motion-safe:animate-[chat-shimmer_2.5s_linear_infinite] ${className}` : "bg-linear-to-r from-base-content/40 via-base-content to-base-content/40 bg-size-[200%_100%] bg-clip-text text-transparent motion-safe:animate-[chat-shimmer_2.5s_linear_infinite]"}>
        {children}
      </span>
    </>
  )
}

export function Spinner({ size = 12 }: { size?: number }) {
  return <LoaderCircle size={size} aria-hidden className="shrink-0 motion-safe:animate-spin" />
}

export function Loader({ label = "Thinking…" }: LoaderProps) {
  return (
    <div role="status" className="flex items-center gap-2 text-sm">
      <Spinner />
      <TextShimmer>{label}</TextShimmer>
    </div>
  )
}
