import { useState } from "react"
import { suggestKindOf } from "@fl0/graph"
import { labelOf, newRetry, readField, sameRaw, toRaw, type Field, type Raw } from "../lib/schemaForm.ts"
import type { TemplateContext } from "../lib/templateSuggest.ts"
import { AdapterSelect, ProviderSelect, SourceSelect } from "./IconSelect.tsx"
import { ChoiceInput } from "./ChoiceInput.tsx"
import { CommandEditor } from "./CommandEditor.tsx"
import { FieldLegend } from "./FieldLegend.tsx"
import { RetryEditor } from "./RetryEditor.tsx"
import { SuggestButton } from "./SuggestButton.tsx"
import { DEFAULT_HINT, EXPRESSION_HINT, EXPRESSION_TAIL, TemplateEditor } from "./TemplateEditor.tsx"
import { ToolsPicker } from "./ToolsPicker.tsx"

type Props = {
  field: Field
  value: unknown
  onCommit(value: unknown): void
  // Checks the schema can't make alone, such as an id another node already has.
  check?(value: unknown): string | undefined
  // Messages from validating the whole Flow that belong to this field.
  issues?: string[]
  tall?: boolean
  // Why the field can't be changed, such as a saved Flow's id; shown under it in place of an editor.
  readOnly?: string
  // The node a template field belongs to, for its {{…}} suggestions.
  templates?: TemplateContext
}

// Holds what was typed until it is valid, so the draft only ever receives values the schema accepts.
export function FieldEditor({ field, value, onCommit, check, issues = [], tall, readOnly, templates }: Props) {
  const [pending, setPending] = useState<{ raw: Raw; error?: string }>()
  const raw = pending?.raw ?? toRaw(field, value)
  const error = pending?.error ?? issues[0]
  const id = `field-${field.key}`

  function change(next: Raw) {
    const read = readField(field, next)
    const error = read.ok ? check?.(read.value) : read.error
    if (!read.ok || error) return setPending({ raw: next, error })

    onCommit(read.value)
    // "1." reads as 1: keep the text as typed until the field loses focus.
    setPending(sameRaw(toRaw(field, read.value), next) ? undefined : { raw: next })
  }

  const props = { id, raw, error, change, field, tall, templates }
  const label = labelOf(field.key)
  // Retry's switch sits where "optional" would: off leaves the node without one.
  const retrySwitch = field.kind === "retry" && !readOnly && (
    <input
      type="checkbox"
      className="toggle toggle-sm toggle-primary"
      aria-label={`${label} enabled`}
      checked={raw !== ""}
      onChange={e => change(e.target.checked ? JSON.stringify(newRetry(field.options)) : "")}
    />
  )

  // The main text of a node that has one gets a ✨ to ask Claude for it; Accept goes through change, as typing does.
  const node = templates?.flow.nodes.find(n => n.id === templates.nodeId)
  const suggest = !readOnly && templates && node && suggestKindOf(node.type, field.key) && (
    <SuggestButton type={node.type} field={field.key} value={raw as string | string[]} context={templates} onAccept={change} />
  )

  return (
    <fieldset className="fieldset" onBlur={() => pending && !pending.error && setPending(undefined)}>
      <FieldLegend htmlFor={field.kind === "tools" || (field.kind === "retry" && raw === "") ? undefined : id} label={label} optional={field.optional} description={field.description} end={retrySwitch || undefined}>{suggest}</FieldLegend>
      {readOnly
        ? <><input id={id} type="text" className="input input-sm w-full font-mono" value={raw as string} readOnly /><p className="label whitespace-normal">{readOnly}</p></>
        : <Widget {...props} />}
      {error && <p className="label whitespace-normal text-error" role="alert">{error}</p>}
    </fieldset>
  )
}

type WidgetProps = { id: string; raw: Raw; error?: string; change(next: Raw): void; field: Field; tall?: boolean; templates?: TemplateContext }

// Templates that make one line, so their box starts one line high.
const ONE_LINE = new Set(["branch", "base", "runTitle"])

function Widget({ id, raw, error, change, field, tall, templates }: WidgetProps) {
  switch (field.kind) {
    case "template":
      // The example first, then how to reach the run's values, which an empty box would otherwise say alone.
      if (templates) return <TemplateEditor id={id} label={labelOf(field.key)} value={raw as string} context={templates} invalid={!!error} tall={tall} size={ONE_LINE.has(field.key) ? "grow" : "box"} hint={ONE_LINE.has(field.key) ? field.placeholder : field.placeholder ? `${field.placeholder}\n\n${DEFAULT_HINT}` : undefined} onChange={change} />
    // falls through: without a node to suggest from, a template is plain text.
    case "expression":
      // `each` was a one-line box, so it starts one line high.
      if (field.kind === "expression" && templates) return <TemplateEditor id={id} label={labelOf(field.key)} value={raw as string} context={templates} invalid={!!error} tall={tall} mode="expression" size={field.key === "each" ? "grow" : "box"} hint={field.placeholder ? `${field.placeholder}\n\n${EXPRESSION_TAIL}` : EXPRESSION_HINT} onChange={change} />
    // falls through: without a node, an expression is plain text.
    case "json":
      if (field.kind === "json" && field.templated && templates) return <TemplateEditor id={id} label={labelOf(field.key)} value={raw as string} context={templates} invalid={!!error} tall={tall} hint={field.placeholder ? `${field.placeholder}\n\n${DEFAULT_HINT}` : undefined} onChange={change} />

      return (
        <textarea
          id={id}
          className={`textarea w-full font-mono text-xs ${tall ? "h-96" : "h-32"} ${error ? "textarea-error" : ""}`}
          value={raw as string}
          placeholder={field.placeholder}
          spellCheck={false}
          aria-invalid={!!error}
          onChange={e => change(e.target.value)}
        />
      )
    case "enum":
      if (field.key === "adapter") return <AdapterSelect id={id} value={raw as string} options={field.options} none={field.optional ? "(none)" : undefined} invalid={!!error} onChange={change} />
      if (field.key === "provider") return <ProviderSelect id={id} value={raw as string} options={field.options} none={field.optional ? "claude (default)" : undefined} invalid={!!error} onChange={change} />
      if (field.key === "source") return <SourceSelect id={id} value={raw as string} options={field.options} invalid={!!error} onChange={change} />

      return <ChoiceInput id={id} label={labelOf(field.key)} value={raw as string} options={field.options} labels={field.optionLabels} none={field.optional ? "(none)" : undefined} invalid={!!error} onChange={change} />
    case "model":
      return <ChoiceInput id={id} label={labelOf(field.key)} value={raw as string} options={field.options} none="(default)" custom context={templates} invalid={!!error} placeholder={field.placeholder} onChange={change} />
    case "tools":
      return <ToolsPicker id={id} items={raw as string[]} options={field.options} change={change} />
    case "retry":
      return <RetryEditor id={id} raw={raw as string} field={field} error={error} change={change} />
    case "toggle":
      return <input id={id} type="checkbox" className="toggle toggle-primary" checked={raw as boolean} onChange={e => change(e.target.checked)} />
    case "list":
      if (field.key === "cmd") return <CommandEditor id={id} items={raw as string[]} error={error} context={templates} change={change} />

      return <ListEditor id={id} items={raw as string[]} error={error} examples={exampleRows(field.example)} change={change} />
    case "map":
      return <MapEditor id={id} rows={raw as [string, string][]} error={error} examples={exampleEntries(field.example)} templates={field.templated ? templates : undefined} change={change} />
    default:
      return (
        <input
          id={id}
          type="text"
          // Plain text for numbers too, so "abc" reaches the schema and gets its message instead of being swallowed.
          inputMode={field.kind === "number" ? "decimal" : undefined}
          className={`input input-sm w-full ${field.kind === "number" ? "font-mono" : ""} ${error ? "input-error" : ""}`}
          value={raw as string}
          placeholder={field.placeholder}
          aria-invalid={!!error}
          onChange={e => change(e.target.value)}
        />
      )
  }
}

// A list's example spread over its rows, so each new row suggests the next; past the last, the first again.
const exampleRows = (example: unknown): string[] => (Array.isArray(example) ? example.map(String) : example === undefined ? [] : [String(example)])
const exampleEntries = (example: unknown): [string, string][] =>
  typeof example === "object" && example !== null && !Array.isArray(example) ? Object.entries(example).map(([k, v]) => [k, String(v)]) : []
const nth = <T,>(rows: T[], i: number): T | undefined => rows[i] ?? rows[0]

function ListEditor({ id, items, error, examples, change }: { id: string; items: string[]; error?: string; examples: string[]; change(next: string[]): void }) {
  const set = (i: number, v: string) => change(items.map((item, j) => (j === i ? v : item)))

  return (
    <div className="flex flex-col gap-1">
      {items.map((item, i) => (
        <div key={i} className="join w-full">
          <input
            id={i === 0 ? id : undefined}
            className={`input input-sm join-item w-full font-mono ${error ? "input-error" : ""}`}
            value={item}
            placeholder={nth(examples, i)}
            aria-label={`Item ${i + 1}`}
            onChange={e => set(i, e.target.value)}
          />
          <button type="button" className="btn btn-sm join-item" aria-label={`Remove item ${i + 1}`} onClick={() => change(items.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button type="button" className="btn btn-ghost btn-xs self-start" onClick={() => change([...items, ""])}>+ Add</button>
    </div>
  )
}

// With templates, each value takes {{…}} and grows with its text; keys are plain names either way.
function MapEditor({ id, rows, error, examples, templates, change }: { id: string; rows: [string, string][]; error?: string; examples: [string, string][]; templates?: TemplateContext; change(next: [string, string][]): void }) {
  const set = (i: number, k: string, v: string) => change(rows.map((row, j) => (j === i ? [k, v] : row)))

  return (
    <div className="flex flex-col gap-1">
      {rows.map(([k, v], i) => (
        <div key={i} className={templates ? "flex w-full items-start gap-1" : "join w-full"}>
          <input
            id={i === 0 ? id : undefined}
            className={`input input-sm ${templates ? "" : "join-item"} w-2/5 font-mono ${error ? "input-error" : ""}`}
            value={k}
            placeholder={nth(examples, i)?.[0] ?? "key"}
            aria-label={`Key ${i + 1}`}
            onChange={e => set(i, e.target.value, v)}
          />
          {templates
            ? <div className="w-3/5 min-w-0"><TemplateEditor id={`${id}-value-${i}`} label={`Value ${i + 1}`} value={v} context={templates} size="grow" hint={nth(examples, i)?.[1] ?? "value"} onChange={text => set(i, k, text)} /></div>
            : (
              <input
                className="input input-sm join-item w-3/5 font-mono"
                value={v}
                placeholder={nth(examples, i)?.[1] ?? "value"}
                aria-label={`Value ${i + 1}`}
                onChange={e => set(i, k, e.target.value)}
              />
            )}
          <button type="button" className={`btn btn-sm ${templates ? "btn-ghost btn-square" : "join-item"}`} aria-label={`Remove entry ${i + 1}`} onClick={() => change(rows.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button type="button" className="btn btn-ghost btn-xs self-start" onClick={() => change([...rows, ["", ""]])}>+ Add</button>
    </div>
  )
}
