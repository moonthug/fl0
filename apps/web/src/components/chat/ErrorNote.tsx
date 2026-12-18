import { CircleAlert, RotateCcw } from "lucide-react"
import type { ErrorNoteProps } from "./types.ts"

export function ErrorNote({ message, onRetry }: ErrorNoteProps) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-box border border-error/30 bg-error/10 p-2 text-sm">
      <CircleAlert size={14} aria-hidden className="mt-0.5 shrink-0 text-error" />
      <span className="flex-1 wrap-anywhere">{message}</span>
      {onRetry && <button type="button" onClick={onRetry} className="btn btn-ghost btn-xs"><RotateCcw size={12} aria-hidden />Retry</button>}
    </div>
  )
}
