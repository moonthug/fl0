import { useState } from "react"
import { isCustom } from "../lib/adapterForm.ts"
import type { TemplateContext } from "../lib/templateSuggest.ts"
import { TemplateEditor } from "./TemplateEditor.tsx"

type Props = {
  id: string
  label: string
  value: string
  options: string[]
  // What each option reads as, when it isn't its value.
  labels?: Record<string, string>
  // The empty choice's name, such as "(default)"; left out, there is no empty choice.
  none?: string
  // Offers "Custom…" for a value typed by hand, with {{…}} suggestions when there is a node to suggest from.
  custom?: boolean
  context?: TemplateContext
  invalid?: boolean
  // An example for the custom text, shown while it is empty.
  placeholder?: string
  onChange(value: string): void
}

const CUSTOM = "\u0000custom"

// One select that looks the same everywhere; a value outside its options shows as itself, or as the custom text when custom is on.
export function ChoiceInput({ id, label, value, options, labels, none, custom, context, invalid, placeholder, onChange }: Props) {
  const [typing, setTyping] = useState(() => !!custom && isCustom(value, options))
  const showText = !!custom && (typing || isCustom(value, options))
  const pick = (next: string) => {
    if (next === CUSTOM) return setTyping(true)
    setTyping(false)
    onChange(next)
  }

  return (
    <div className="flex flex-col gap-1">
      <select id={id} className={`select select-sm w-full ${invalid ? "select-error" : ""}`} value={showText ? CUSTOM : value} aria-invalid={invalid} onChange={e => pick(e.target.value)}>
        {none !== undefined && <option value="">{none}</option>}
        {/* A required value not chosen yet says so, rather than showing the first option as if it were set. */}
        {none === undefined && value === "" && !showText && <option value="" disabled>Choose…</option>}
        {!custom && isCustom(value, options) && <option value={value}>{value} (not found)</option>}
        {options.map(o => <option key={o} value={o}>{labels?.[o] ?? o}</option>)}
        {custom && <option value={CUSTOM}>Custom…</option>}
      </select>
      {showText && (context
        ? <TemplateEditor id={`${id}-custom`} label={`${label} (custom)`} value={value} context={context} invalid={invalid} size="grow" hint={placeholder} onChange={onChange} />
        : <input id={`${id}-custom`} type="text" className={`input input-sm w-full font-mono ${invalid ? "input-error" : ""}`} aria-label={`${label} (custom)`} value={value} placeholder={placeholder} onChange={e => onChange(e.target.value)} />)}
    </div>
  )
}
