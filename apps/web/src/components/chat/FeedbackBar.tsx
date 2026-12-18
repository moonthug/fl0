import { ThumbsDown, ThumbsUp, X } from "lucide-react"
import type { FeedbackBarProps } from "./types.ts"

export function FeedbackBar({ title = "Helpful?", onHelpful, onNotHelpful, onClose }: FeedbackBarProps) {
  return (
    <div role="group" aria-label={title} className="flex items-center gap-0.5 self-start rounded-field border border-base-300 px-1.5 text-xs">
      <span className="mr-1 opacity-60">{title}</span>
      <button type="button" onClick={onHelpful} aria-label="Helpful" title="Helpful" className="btn btn-ghost btn-xs btn-square"><ThumbsUp size={12} aria-hidden /></button>
      <button type="button" onClick={onNotHelpful} aria-label="Not helpful" title="Not helpful" className="btn btn-ghost btn-xs btn-square"><ThumbsDown size={12} aria-hidden /></button>
      {onClose && <button type="button" onClick={onClose} aria-label="Close" title="Close" className="btn btn-ghost btn-xs btn-square"><X size={12} aria-hidden /></button>}
    </div>
  )
}
