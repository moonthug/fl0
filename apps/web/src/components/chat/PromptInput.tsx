import { useLayoutEffect, useRef, type KeyboardEvent } from "react"
import { ArrowUp, Square } from "lucide-react"
import { FLOW_SUGGEST_LIMITS } from "@fl0/graph"
import type { PromptInputProps } from "./types.ts"

const MAX_HEIGHT = 240

// The count shows only near the limit, so it stays out of the way until it matters.
const COUNT_FROM = 0.8

export function PromptInput({ value, onChange, onSubmit, onStop, working = false, disabled = false, placeholder = "Describe what you want…", maxLength = FLOW_SUGGEST_LIMITS.message, controls, inputRef, label = "Message" }: PromptInputProps) {
  const own = useRef<HTMLTextAreaElement>(null)
  const box = inputRef ?? own
  const canSend = !working && !disabled && value.trim().length > 0

  // Grows with its text up to a cap, then scrolls.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`
  }, [value, box])

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (canSend) onSubmit()
  }

  return (
    <div className={disabled ? "flex flex-col gap-1 rounded-box border border-base-300 bg-base-200 p-2 opacity-60" : "flex flex-col gap-1 rounded-box border border-base-300 bg-base-200 p-2 focus-within:border-primary/60"}>
      <textarea
        ref={box}
        rows={1}
        value={value}
        onChange={e => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        maxLength={maxLength}
        disabled={disabled}
        aria-label={label}
        className="w-full resize-none bg-transparent px-1 text-sm leading-5 outline-none placeholder:opacity-50"
      />
      <div className="flex items-center gap-1">
        {controls}
        <span className="flex-1" />
        {value.length >= maxLength * COUNT_FROM && (
          <span className={value.length >= maxLength ? "font-mono text-xs text-error" : "font-mono text-xs opacity-50"} aria-live="polite">{value.length}/{maxLength}</span>
        )}
        {working
          ? <button type="button" onClick={onStop} disabled={!onStop} aria-label="Stop" title="Stop" className="btn btn-circle btn-xs btn-neutral"><Square size={10} fill="currentColor" aria-hidden /></button>
          : <button type="button" onClick={onSubmit} disabled={!canSend} aria-label="Send" title="Send (Enter)" className="btn btn-circle btn-xs btn-primary"><ArrowUp size={14} aria-hidden /></button>}
      </div>
    </div>
  )
}
