import type { PromptSuggestionProps, PromptSuggestionsProps } from "./types.ts"

// The highlighted part is found without regard to case, the way it was typed.
function Highlighted({ text, highlight }: { text: string; highlight?: string }) {
  const at = highlight ? text.toLowerCase().indexOf(highlight.toLowerCase()) : -1
  if (!highlight || at < 0) return <>{text}</>

  return <>{text.slice(0, at)}<mark className="bg-transparent font-semibold text-primary">{text.slice(at, at + highlight.length)}</mark>{text.slice(at + highlight.length)}</>
}

export function PromptSuggestion({ text, onPick, highlight, disabled }: PromptSuggestionProps) {
  return (
    <button type="button" onClick={() => onPick(text)} disabled={disabled} className="btn btn-xs h-auto min-h-6 rounded-full border-base-300 bg-base-200 py-1 font-normal whitespace-normal text-left hover:border-primary/50">
      <Highlighted text={text} highlight={highlight} />
    </button>
  )
}

export function PromptSuggestions({ suggestions, onPick, label = "Suggestions", disabled }: PromptSuggestionsProps) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1">
      {suggestions.map(s => <PromptSuggestion key={s} text={s} onPick={onPick} disabled={disabled} />)}
    </div>
  )
}
