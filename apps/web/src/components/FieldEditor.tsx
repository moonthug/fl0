import { useState } from "react"
import { labelOf, readField, sameRaw, toRaw, type Field, type Raw } from "../lib/schemaForm.ts"
import type { TemplateContext } from "../lib/templateSuggest.ts"
import { TemplateEditor } from "./TemplateEditor.tsx"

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

  return (
    <fieldset className="fieldset" onBlur={() => pending && !pending.error && setPending(undefined)}>
      <legend className="fieldset-legend">
        <label htmlFor={id}>{labelOf(field.key)}</label>
        {field.optional && <span className="font-normal opacity-50">optional</span>}
      </legend>
      {readOnly
        ? <><input id={id} type="text" className="input input-sm w-full font-mono" value={raw as string} readOnly /><p className="label whitespace-normal">{readOnly}</p></>
        : <Widget {...props} />}
      {field.help && <p className="label whitespace-normal">{field.help}</p>}
      {error && <p className="label whitespace-normal text-error" role="alert">{error}</p>}
    </fieldset>
  )
}

type WidgetProps = { id: string; raw: Raw; error?: string; change(next: Raw): void; field: Field; tall?: boolean; templates?: TemplateContext }

function Widget({ id, raw, error, change, field, tall, templates }: WidgetProps) {
  switch (field.kind) {
    case "template":
      if (templates) return <TemplateEditor id={id} label={labelOf(field.key)} value={raw as string} context={templates} invalid={!!error} tall={tall} onChange={change} />
    // falls through: without a node to suggest from, a template is plain text.
    case "textarea":
    case "json":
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
      return (
        <select id={id} className={`select select-sm w-full ${error ? "select-error" : ""}`} value={raw as string} aria-invalid={!!error} onChange={e => change(e.target.value)}>
          {field.optional && <option value="">(none)</option>}
          {!field.options.includes(raw as string) && raw !== "" && <option value={raw as string}>{raw as string}</option>}
          {field.options.map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      )
    case "toggle":
      return <input id={id} type="checkbox" className="toggle toggle-primary" checked={raw as boolean} onChange={e => change(e.target.checked)} />
    case "list":
      return <ListEditor id={id} items={raw as string[]} error={error} change={change} />
    case "map":
      return <MapEditor id={id} rows={raw as [string, string][]} error={error} change={change} />
    default:
      return (
        <input
          id={id}
          type="text"
          // Plain text for numbers too, so "abc" reaches the schema and gets its message instead of being swallowed.
          inputMode={field.kind === "number" ? "decimal" : undefined}
          className={`input input-sm w-full ${field.kind === "number" ? "font-mono" : ""} ${error ? "input-error" : ""}`}
          value={raw as string}
          aria-invalid={!!error}
          onChange={e => change(e.target.value)}
        />
      )
  }
}

function ListEditor({ id, items, error, change }: { id: string; items: string[]; error?: string; change(next: string[]): void }) {
  const set = (i: number, v: string) => change(items.map((item, j) => (j === i ? v : item)))

  return (
    <div className="flex flex-col gap-1">
      {items.map((item, i) => (
        <div key={i} className="join w-full">
          <input
            id={i === 0 ? id : undefined}
            className={`input input-sm join-item w-full font-mono ${error ? "input-error" : ""}`}
            value={item}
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

function MapEditor({ id, rows, error, change }: { id: string; rows: [string, string][]; error?: string; change(next: [string, string][]): void }) {
  const set = (i: number, k: string, v: string) => change(rows.map((row, j) => (j === i ? [k, v] : row)))

  return (
    <div className="flex flex-col gap-1">
      {rows.map(([k, v], i) => (
        <div key={i} className="join w-full">
          <input
            id={i === 0 ? id : undefined}
            className={`input input-sm join-item w-2/5 font-mono ${error ? "input-error" : ""}`}
            value={k}
            placeholder="key"
            aria-label={`Key ${i + 1}`}
            onChange={e => set(i, e.target.value, v)}
          />
          <input
            className="input input-sm join-item w-3/5 font-mono"
            value={v}
            placeholder="value"
            aria-label={`Value ${i + 1}`}
            onChange={e => set(i, k, e.target.value)}
          />
          <button type="button" className="btn btn-sm join-item" aria-label={`Remove entry ${i + 1}`} onClick={() => change(rows.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button type="button" className="btn btn-ghost btn-xs self-start" onClick={() => change([...rows, ["", ""]])}>+ Add</button>
    </div>
  )
}
