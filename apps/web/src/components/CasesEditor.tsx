import { ArrowDown, ArrowUp, X } from "lucide-react"
import { useState } from "react"
import { OTHERWISE, SwitchCase } from "@fl0/graph"
import type { TemplateContext } from "../lib/templateSuggest.ts"
import { uniqueId } from "../lib/draft.ts"
import { FieldLegend } from "./FieldLegend.tsx"
import { TemplateEditor } from "./TemplateEditor.tsx"

type Props = { cases: SwitchCase[]; onChange(cases: SwitchCase[]): void; templates: TemplateContext; issues?: string[]; description?: string }

// A switch's cases in the order they are checked, each a name and a condition, with otherwise always last.
export function CasesEditor({ cases, onChange, templates, issues = [], description }: Props) {
  const set = (i: number, patch: Partial<SwitchCase>) => onChange(cases.map((c, j) => (j === i ? { ...c, ...patch } : c)))
  const swap = (i: number, j: number) => onChange(cases.map((c, k) => (k === i ? cases[j]! : k === j ? cases[i]! : c)))
  const add = () => onChange([...cases, { id: uniqueId("case", cases.map(c => c.id)), when: "false" }])

  return (
    <fieldset className="fieldset">
      <FieldLegend label="Cases" description={description} />
      <ol className="flex flex-col gap-2">
        {cases.map((c, i) => (
          // By place, so a case keeps its focus while it is renamed.
          <li key={i} className="flex flex-col gap-1 rounded-box border border-base-300 p-2">
            <div className="flex items-center gap-1">
              <CaseName id={c.id} label={`Case ${i + 1} name`} taken={cases.filter((_, j) => j !== i).map(o => o.id)} onRename={id => set(i, { id })} />
              <button type="button" className="btn btn-ghost btn-sm btn-square" aria-label={`Move ${c.id} up`} title="Move up" disabled={i === 0} onClick={() => swap(i, i - 1)}><ArrowUp size={14} aria-hidden /></button>
              <button type="button" className="btn btn-ghost btn-sm btn-square" aria-label={`Move ${c.id} down`} title="Move down" disabled={i === cases.length - 1} onClick={() => swap(i, i + 1)}><ArrowDown size={14} aria-hidden /></button>
              <button type="button" className="btn btn-ghost btn-sm btn-square" aria-label={`Remove ${c.id}`} title="Remove" disabled={cases.length === 1} onClick={() => onChange(cases.filter((_, j) => j !== i))}><X size={14} aria-hidden /></button>
            </div>
            <TemplateEditor id={`field-case-${i}`} label={`${c.id} condition`} value={c.when} context={templates} mode="expression" size="grow" hint="nodes.review.output.approved" onChange={when => set(i, { when })} />
          </li>
        ))}
        <li className="rounded-box border border-dashed border-base-300 px-3 py-2 text-xs italic opacity-60">{OTHERWISE}</li>
      </ol>
      <button type="button" className="btn btn-ghost btn-xs self-start" onClick={add}>+ Add case</button>
      {issues.map(message => <p key={message} className="label whitespace-normal text-error" role="alert">{message}</p>)}
    </fieldset>
  )
}

// Holds a name until it is one a case can have, as edges leave by it.
function CaseName({ id, label, taken, onRename }: { id: string; label: string; taken: string[]; onRename(id: string): void }) {
  const [typed, setTyped] = useState<string>()
  const error = typed === undefined ? undefined : nameError(typed, taken)

  function change(next: string) {
    if (nameError(next, taken)) return setTyped(next)
    setTyped(undefined)
    if (next !== id) onRename(next)
  }

  return (
    <input
      className={`input input-sm min-w-0 flex-1 font-mono ${error ? "input-error" : ""}`}
      value={typed ?? id}
      aria-label={label}
      aria-invalid={!!error}
      title={error}
      spellCheck={false}
      onChange={e => change(e.target.value)}
      onBlur={() => setTyped(undefined)}
    />
  )
}

function nameError(id: string, taken: string[]): string | undefined {
  if (id === OTHERWISE) return `"${OTHERWISE}" is every switch's last way out`
  if (taken.includes(id)) return `another case is called "${id}"`
  const read = SwitchCase.shape.id.safeParse(id)

  return read.success ? undefined : read.error.issues[0]!.message
}
