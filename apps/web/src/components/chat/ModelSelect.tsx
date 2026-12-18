import { CLAUDE_MODELS, type ClaudeModel } from "@fl0/graph"
import { modelLabel } from "../SuggestButton.tsx"
import type { ModelSelectProps } from "./types.ts"

export function ModelSelect({ value, onChange, disabled }: ModelSelectProps) {
  return (
    <select value={value} onChange={e => onChange(e.target.value as ClaudeModel)} disabled={disabled} aria-label="Model" title="Model" className="select select-ghost select-xs w-auto">
      {CLAUDE_MODELS.map(m => <option key={m} value={m}>{modelLabel(m)}</option>)}
    </select>
  )
}
