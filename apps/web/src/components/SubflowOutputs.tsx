import { Plus, X } from "lucide-react"
import { FlowFields, SubflowOutput, type Flow } from "@fl0/graph"
import type { OutputCatalog } from "@fl0/graph"
import { descriptionOf } from "../lib/schemaForm.ts"
import { outputValueContext, type SubflowOutputs as Declared } from "../lib/templateSuggest.ts"
import { FieldLegend } from "./FieldLegend.tsx"
import { TemplateEditor } from "./TemplateEditor.tsx"

const TYPES = SubflowOutput.shape.type.options

// A fresh key, so a new row never collides with one already declared.
function nextKey(outputs: readonly SubflowOutput[]): string {
  let n = outputs.length + 1
  while (outputs.some(o => o.key === `output${n}`)) n++

  return `output${n}`
}

type Props = {
  flow: Flow
  catalog?: OutputCatalog
  subflowOutputs?: Declared
  // Validate's messages by path within outputs: "" for the list, "<i>" or "<i>.<field>" for a row.
  issues?: Map<string, string[]>
  onChange(outputs: SubflowOutput[]): void
}

// A Subflow's outputs, each read from its Run by a template; each change is one call, so the draft makes it one undo step.
export function SubflowOutputs({ flow, catalog, subflowOutputs, issues, onChange }: Props) {
  const outputs = flow.outputs ?? []
  const edit = (i: number, patch: Partial<SubflowOutput>) => onChange(outputs.map((o, j) => (j === i ? { ...o, ...patch } : o)))
  const rowIssues = (i: number) => [...issues ?? []].filter(([path]) => path === String(i) || path.startsWith(`${i}.`)).flatMap(([, m]) => m)

  return (
    <fieldset className="fieldset" data-outputs>
      <FieldLegend label="Outputs" optional description={descriptionOf(FlowFields.shape.outputs)} />
      {outputs.map((output, i) => {
        const n = i + 1
        const problems = rowIssues(i)
        return (
          <div key={i} data-output-row={i} className="flex flex-col gap-1 rounded border border-base-300 p-1.5">
            <div className="flex items-center gap-1">
              <input className={`input input-xs w-0 flex-1 font-mono ${problems.length ? "input-error" : ""}`} aria-label={`Output ${n} key`} value={output.key} onChange={e => edit(i, { key: e.target.value })} />
              <select className="select select-xs w-24" aria-label={`Output ${n} type`} value={output.type} onChange={e => edit(i, { type: e.target.value as SubflowOutput["type"] })}>
                {TYPES.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
              <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label={`Remove output ${n}`} onClick={() => onChange(outputs.filter((_, j) => j !== i))}><X size={12} aria-hidden /></button>
            </div>
            <TemplateEditor id={`output-${i}-value`} label={`Output ${n} value`} value={output.value} size="grow" invalid={problems.length > 0} context={outputValueContext(flow, catalog, subflowOutputs)} onChange={value => edit(i, { value })} />
            {problems.map(m => <p key={m} className="label whitespace-normal text-error" role="alert">{m}</p>)}
          </div>
        )
      })}
      <button type="button" className="btn btn-ghost btn-xs self-start" aria-label="Add output" onClick={() => onChange([...outputs, { key: nextKey(outputs), type: "string", value: "" }])}><Plus size={12} aria-hidden />Add output</button>
      {issues?.get("")?.map(m => <p key={m} className="label whitespace-normal text-error" role="alert">{m}</p>)}
    </fieldset>
  )
}
