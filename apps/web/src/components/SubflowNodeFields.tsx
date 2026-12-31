import { ExternalLink, Plus, X } from "lucide-react"
import { useEffect, useState } from "react"
import { manualInputs, type FlowNode, type TriggerInput } from "@fl0/graph"
import { api, type FlowSummary } from "../lib/api.ts"
import { formatRoute } from "../lib/route.ts"
import { returnPath, type TemplateContext } from "../lib/templateSuggest.ts"
import { SubflowMark } from "./SubflowMark.tsx"
import { TemplateEditor } from "./TemplateEditor.tsx"

type SubflowNode = Extract<FlowNode, { type: "subflow" }>

type Props = {
  node: SubflowNode
  subflows: readonly FlowSummary[]
  // Flows without kind, which a subflow Node may still run until they are converted.
  plainFlows?: readonly FlowSummary[]
  // What the input's templates read, with the item when the node runs for each of a list.
  templates: TemplateContext
  issues?: string[]
  onChange(patch: Partial<SubflowNode>): void
}

// A subflow Node's Subflow, the input it gives it as the Subflow declares it, and what it returns (ADR 0031).
export function SubflowNodeFields({ node, subflows, plainFlows = [], templates, issues, onChange }: Props) {
  const plain = subflows.some(s => s.id === node.flow) ? undefined : plainFlows.find(f => f.id === node.flow)
  const plainInputs = usePlainInputs(plain?.id)
  // A Flow without kind is listed without its inputs, so they are read from its manual trigger.
  const chosen = subflows.find(s => s.id === node.flow) ?? (plain && { ...plain, inputs: plainInputs })
  const input = node.input ?? {}
  const declared = chosen?.inputs ?? []
  const [newKey, setNewKey] = useState("")
  const addKey = () => {
    const key = newKey.trim()
    if (!key || Object.hasOwn(input, key)) return
    onChange({ input: { ...input, [key]: "" } })
    setNewKey("")
  }
  // Keys the Subflow doesn't declare stay shown, so nothing in the file is dropped unseen.
  const extra = Object.keys(input).filter(k => !declared.some(d => d.key === k))
  // An emptied declared input is left out; an undeclared one keeps its row until removed.
  const setInput = (key: string, value: string | undefined) => {
    const { [key]: _, ...rest } = input
    const drop = value === undefined || (value === "" && declared.some(d => d.key === key))
    const next = drop ? rest : { ...input, [key]: value }
    // An empty input stays: with each it gives every child no inputs, which handing each item over is not.
    onChange({ input: next })
  }
  // With each and no input, the run checks each item against the inputs, as validate does; a Flow without kind and no input gets this Run's trigger, which validate skips too.
  const forwarding = node.input === undefined && (node.each !== undefined || plain !== undefined)
  // Own keys only, so an input named toString isn't read off the prototype.
  const valueOf = (key: string) => (Object.hasOwn(input, key) ? input[key]! : "")
  const missing = forwarding ? [] : declared.filter(d => d.required && !valueOf(d.key))

  return (
    <>
      <fieldset className="fieldset">
        <legend className="fieldset-legend">Subflow</legend>
        <div className="flex items-center gap-2">
          <SubflowMark />
          <select className="select select-sm w-0 flex-1" aria-label="Subflow" value={node.flow} onChange={e => onChange({ flow: e.target.value })}>
            {!chosen && <option value={node.flow} disabled>{node.flow ? `${node.flow} (not a Subflow)` : "Pick a Subflow"}</option>}
            {subflows.map(s => <option key={s.id} value={s.id}>{s.name} · {s.id}{s.version !== undefined ? ` · v${s.version}` : ""}</option>)}
            {plainFlows.length > 0 && (
              <optgroup label="Flows without kind: subflow">
                {plainFlows.map(f => <option key={f.id} value={f.id}>{f.name} · {f.id}</option>)}
              </optgroup>
            )}
          </select>
        </div>
        {node.flow && (
          <a data-open-subflow className="link link-primary inline-flex items-center gap-1 text-xs" href={formatRoute({ page: "editor", flowId: node.flow })}>
            Open in the Editor<ExternalLink size={11} aria-hidden />
          </a>
        )}
        {issues?.map(m => <p key={m} className="label whitespace-normal text-error" role="alert">{m}</p>)}
      </fieldset>

      <fieldset className="fieldset">
        <legend className="fieldset-legend">Input</legend>
        {forwarding && node.each === undefined && <p className="text-xs opacity-60">{chosen?.name ?? node.flow} gets this Run's trigger data as its input; fill a key below to map it instead.</p>}
        {forwarding && node.each !== undefined && <p className="text-xs opacity-60">Each item is passed to {chosen?.name ?? node.flow} as its input; fill a key below to map it instead.</p>}
        {node.each !== undefined && !forwarding && (
          <button type="button" className="btn btn-ghost btn-xs justify-self-start" aria-label="Pass each item as its input" onClick={() => onChange({ input: undefined })}>
            Pass each item as its input instead
          </button>
        )}
        {chosen && !declared.length && !extra.length && <p className="text-xs opacity-60">{chosen.name} takes no inputs.</p>}
        {declared.map(d => (
          <div key={d.key} data-subflow-input={d.key} className="flex flex-col gap-0.5">
            <span className="flex items-center gap-1.5 text-xs">
              <span className="font-mono font-semibold">{d.key}</span>
              {d.required && <span className="text-error" aria-label="required" title="required">*</span>}
              <span className="rounded bg-base-300 px-1 font-mono opacity-70">{d.type}</span>
              {d.description && <span className="truncate opacity-60">{d.description}</span>}
            </span>
            <TemplateEditor id={`subflow-input-${d.key}`} label={`Input ${d.key}`} value={valueOf(d.key)} size="grow" context={templates} onChange={v => setInput(d.key, v)} />
          </div>
        ))}
        {extra.map(key => (
          <div key={key} data-subflow-input={key} className="flex flex-col gap-0.5">
            <span className="flex items-center gap-1.5 text-xs">
              <span className="font-mono font-semibold">{key}</span>
              <span className="text-warning">not declared by {chosen?.name ?? node.flow}</span>
              <button type="button" className="btn btn-ghost btn-xs btn-square ml-auto" aria-label={`Remove input ${key}`} onClick={() => setInput(key, undefined)}><X size={12} aria-hidden /></button>
            </span>
            <TemplateEditor id={`subflow-input-${key}`} label={`Input ${key}`} value={valueOf(key)} size="grow" context={templates} onChange={v => setInput(key, v)} />
          </div>
        ))}
        {node.flow && (
          <div className="flex items-center gap-1">
            <input className="input input-xs flex-1 font-mono" aria-label="New input key" placeholder="key" value={newKey} onChange={e => setNewKey(e.target.value)} onKeyDown={e => e.key === "Enter" && addKey()} />
            <button type="button" className="btn btn-ghost btn-xs" aria-label="Add input key" disabled={!newKey.trim()} onClick={addKey}><Plus size={12} aria-hidden />Add input</button>
          </div>
        )}
        {chosen && missing.map(d => <p key={d.key} data-missing={d.key} className="label whitespace-normal text-error">{chosen.name} needs {d.key}</p>)}
      </fieldset>

      {plain && (
        <fieldset data-plain-flow className="fieldset">
          <legend className="fieldset-legend">Returns</legend>
          <p className="text-xs opacity-60 whitespace-normal">{plain.name} has no <code>kind: subflow</code>, so it declares no outputs: the node returns its Run's <code>runId</code>, <code>status</code> and each of its nodes' outputs by node id under <code>output</code>.</p>
        </fieldset>
      )}
      {chosen && !plain && (
        <fieldset data-returns className="fieldset">
          <legend className="fieldset-legend">Returns</legend>
          {node.each !== undefined && (
            <p data-each className="text-xs opacity-60">
              Runs once per item: each child's outputs sit under its entry{node.toleratedFailures !== undefined && <>, in <code>items</code>, with <code>failed</code> and <code>succeeded</code> counts</>}.
            </p>
          )}
          {!chosen.outputs?.length && <p className="text-xs opacity-60">{chosen.name} declares no outputs.</p>}
          {chosen.outputs?.map(o => (
            <div key={o.key} className="flex items-center gap-1.5 text-xs">
              <span className="font-mono font-semibold">{o.key}</span>
              <span className="rounded bg-base-300 px-1 font-mono opacity-70">{o.type}</span>
              <code className="ml-auto truncate font-mono opacity-70 select-all" title="The path a parent reads">{returnPath(node, o.key)}</code>
            </div>
          ))}
        </fieldset>
      )}
    </>
  )
}

// The manual trigger's inputs of a Flow without kind, read from the Flow itself; none until it loads.
function usePlainInputs(flowId: string | undefined): TriggerInput[] {
  const [inputs, setInputs] = useState<TriggerInput[]>([])
  useEffect(() => {
    let live = true
    setInputs([])
    // Started in a then, so a lookup that throws at once is caught like one that fails later.
    if (flowId) void Promise.resolve(flowId).then(api.flow).then(entry => live && entry.ok && setInputs(manualInputs(entry.flow)), () => {})
    return () => { live = false }
  }, [flowId])

  return inputs
}
