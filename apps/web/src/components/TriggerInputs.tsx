import { useEffect, useState } from "react"
import { ChevronDown, ChevronUp, Plus, TriangleAlert, X } from "lucide-react"
import { manualInputs, TRIGGER_INPUT_TYPES, TriggerNode, type Flow, type TriggerInput } from "@fl0/graph"
import { api } from "../lib/api.ts"
import { descriptionOf } from "../lib/schemaForm.ts"
import { FieldLegend } from "./FieldLegend.tsx"

// The top-level keys the Flow's {{trigger.…}} templates read, once each, in the order they appear.
export function readTriggerKeys(flow: Flow): string[] {
  const keys = [...JSON.stringify(flow.nodes).matchAll(/\{\{\s*trigger\.([\w-]+)/g)].map(m => m[1] as string)

  return [...new Set(keys)]
}

// The top-level keys the Flow reads inside, such as issue in {{trigger.issue.key}}, which only an object input can hold.
export function nestedTriggerKeys(flow: Flow): Set<string> {
  return new Set([...JSON.stringify(flow.nodes).matchAll(/\{\{\s*trigger\.([\w-]+)\./g)].map(m => m[1] as string))
}

// A fresh key, so a new row never collides with one already declared.
function nextKey(inputs: readonly TriggerInput[]): string {
  let n = inputs.length + 1
  while (inputs.some(i => i.key === `input${n}`)) n++

  return `input${n}`
}

type Props = { flow: Flow; inputs: TriggerInput[] | undefined; issues?: string[]; onChange(inputs: TriggerInput[] | undefined): void }

// A manual trigger's declared inputs: each change is one call, so the draft makes it one undo step.
export function TriggerInputs({ flow, inputs = [], issues, onChange }: Props) {
  const set = (next: TriggerInput[]) => onChange(next.length ? next : undefined)
  const edit = (i: number, patch: Partial<TriggerInput>) => set(inputs.map((input, j) => {
    if (j !== i) return input
    const merged = { ...input, ...patch }
    // An emptied default or description is left out, not kept as "".
    for (const k of ["default", "description"] as const) if (merged[k] === "") delete merged[k]
    return merged
  }))
  const move = (i: number, by: -1 | 1) => {
    const next = [...inputs]
    ;[next[i], next[i + by]] = [next[i + by]!, next[i]!]
    set(next)
  }
  const undeclared = readTriggerKeys(flow).filter(k => !inputs.some(i => i.key === k))
  const nested = nestedTriggerKeys(flow)

  return (
    <fieldset className="fieldset">
      <FieldLegend label="Inputs" optional description={descriptionOf(TriggerNode.shape.inputs)} />
      {inputs.length > 0 && (
        <div className="grid grid-cols-[minmax(4rem,1.1fr)_5rem_auto_minmax(3.5rem,0.8fr)_1fr_auto] items-center gap-1 text-xs">
          <span className="opacity-60">key</span><span className="opacity-60">type</span><span className="opacity-60" title="required">req</span>
          <span className="opacity-60">default</span><span className="opacity-60">description</span><span />
          {inputs.map((input, i) => {
            const n = i + 1
            return (
              <div key={i} className="contents">
                <input className="input input-xs font-mono" aria-label={`Input ${n} key`} value={input.key} onChange={e => edit(i, { key: e.target.value })} />
                <select className="select select-xs" aria-label={`Input ${n} type`} value={input.type} onChange={e => edit(i, { type: e.target.value as TriggerInput["type"] })}>
                  {TRIGGER_INPUT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
                <input type="checkbox" className="checkbox checkbox-xs" aria-label={`Input ${n} required`} checked={input.required} onChange={e => edit(i, { required: e.target.checked })} />
                <input className="input input-xs font-mono" aria-label={`Input ${n} default`} value={input.default ?? ""} onChange={e => edit(i, { default: e.target.value })} />
                <input className="input input-xs" aria-label={`Input ${n} description`} value={input.description ?? ""} onChange={e => edit(i, { description: e.target.value })} />
                <span className="flex">
                  <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label={`Move input ${n} up`} disabled={i === 0} onClick={() => move(i, -1)}><ChevronUp size={12} aria-hidden /></button>
                  <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label={`Move input ${n} down`} disabled={i === inputs.length - 1} onClick={() => move(i, 1)}><ChevronDown size={12} aria-hidden /></button>
                  <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label={`Remove input ${n}`} onClick={() => set(inputs.filter((_, j) => j !== i))}><X size={12} aria-hidden /></button>
                </span>
              </div>
            )
          })}
        </div>
      )}
      <button type="button" className="btn btn-ghost btn-xs self-start" aria-label="Add input" onClick={() => set([...inputs, { key: nextKey(inputs), type: "string", required: false }])}><Plus size={12} aria-hidden />Add input</button>
      {undeclared.length > 0 && (
        <div className="flex flex-wrap items-center gap-1" title="Read as {{trigger.…}} but not declared">
          <TriangleAlert size={12} className="text-warning" aria-label="Read but not declared" />
          {undeclared.map(k => (
            <button key={k} type="button" className="badge badge-warning badge-sm gap-1 font-mono" aria-label={`Add trigger.${k}`} onClick={() => set([...inputs, { key: k, type: nested.has(k) ? "object" : "string", required: false }])}>
              trigger.{k}<Plus size={10} aria-hidden />
            </button>
          ))}
        </div>
      )}
      {issues?.map(m => <p key={m} className="label whitespace-normal text-error" role="alert">{m}</p>)}
    </fieldset>
  )
}

// The child Flow's declared input keys a subflow Node's input doesn't give yet, each added in a click.
export function SubflowInputKeys({ flowId, input, onAdd }: { flowId: string; input: Record<string, string> | undefined; onAdd(key: string): void }) {
  const [declared, setDeclared] = useState<TriggerInput[]>([])
  useEffect(() => {
    let live = true
    setDeclared([])
    // Started in a then, so a lookup that throws at once is caught like one that fails later.
    if (flowId) void Promise.resolve(flowId).then(api.flow).then(entry => live && entry.ok && setDeclared(manualInputs(entry.flow)), () => {})
    return () => { live = false }
  }, [flowId])
  const missing = declared.filter(i => !Object.hasOwn(input ?? {}, i.key))
  if (!missing.length) return null

  return (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      <span className="opacity-60">{flowId} takes</span>
      {missing.map(i => (
        <button key={i.key} type="button" className={`badge badge-sm gap-1 font-mono ${i.required ? "badge-warning" : "badge-ghost"}`} title={i.description ?? `${i.type}${i.required ? ", required" : ""}`} aria-label={`Add input ${i.key}`} onClick={() => onAdd(i.key)}>
          {i.key}{i.required && "*"}<Plus size={10} aria-hidden />
        </button>
      ))}
    </div>
  )
}
