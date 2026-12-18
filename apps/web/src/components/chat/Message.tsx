import { Markdown } from "../NodeLogView.tsx"
import type { MessageProps } from "./types.ts"

export function Message({ from, text, children }: MessageProps) {
  if (from === "user") {
    return (
      <div className="flex justify-end" data-from="user">
        <p className="max-w-[85%] rounded-box bg-base-300 px-3 py-2 text-sm whitespace-pre-wrap wrap-anywhere">{text}</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1" data-from="assistant">
      <div className="wrap-anywhere"><Markdown text={text} /></div>
      {children}
    </div>
  )
}
