import { ExternalLink, X } from "lucide-react"
import type { FlowNode } from "@fl0/graph"
import type { FlowSummary } from "../lib/api.ts"
import { formatRoute } from "../lib/route.ts"
import { returnPath, type TemplateContext } from "../lib/templateSuggest.ts"
import { SubflowMark } from "./SubflowMark.tsx"
import { TemplateEditor } from "./TemplateEditor.tsx"

type SubflowNode = Extract<FlowNode, { type: "subflow" }>

type Props = {
  node: SubflowNode
  subflows: readonly FlowSummary[]
  // What the input's templates read, with the item when the node runs for each of a list.
  templates: TemplateContext
  issues?: string[]
  onChange(patch: Partial<SubflowNode>): void
}

// A subflow Node's Subflow, the input it gives it as the Subflow declares it, and what it returns (ADR 0031).
export function SubflowNodeFields({ node, subflows, templates, issues, onChange }: Props) {
  const chosen = subflows.find(s => s.id === node.flow)
  const input = node.input ?? {}
  const declared = chosen?.inputs ?? []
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
  // With each and no input, the run checks each item against the inputs, as validate does.
  const forwarding = node.each !== undefined && node.input === undefined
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
        {forwarding && <p className="text-xs opacity-60">Each item is passed to {chosen?.name ?? node.flow} as its input; fill a key below to map it instead.</p>}
        {node.each !== undefined && !forwarding && (
          <button type="button" className="btn btn-ghost btn-xs self-start" aria-label="Pass each item as its input" onClick={() => onChange({ input: undefined })}>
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
        {chosen && missing.map(d => <p key={d.key} data-missing={d.key} className="label whitespace-normal text-error">{chosen.name} needs {d.key}</p>)}
      </fieldset>

      {chosen && (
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
