import { useState } from "react"
import type { JsonSchema } from "@fl0/graph"
import { adapterKeys, unknownKeys, writeKey, type AdapterKey } from "../lib/adapterForm.ts"
import { labelOf, readField, type Field } from "../lib/schemaForm.ts"
import type { TemplateContext } from "../lib/templateSuggest.ts"
import { ChoiceInput } from "./ChoiceInput.tsx"
import { FieldLegend } from "./FieldLegend.tsx"
import { DEFAULT_HINT, TemplateEditor } from "./TemplateEditor.tsx"

type Props = {
  // The node's config or args field, whose schema checks the whole record.
  field: Field
  value?: Record<string, string>
  // What the adapter's trigger or op takes, from the catalog.
  schema: JsonSchema
  // A store op's args take {{…}} templates; a trigger's config is plain text.
  templates?: TemplateContext
  issues?: string[]
  onCommit(value: Record<string, string>): void
}

// One field per key the adapter takes, written back into the node's record of strings; keys it doesn't know stay editable.
export function AdapterFields({ field, value = {}, schema, templates, issues = [], onCommit }: Props) {
  const [error, setError] = useState<string>()
  const keys = adapterKeys(schema)
  const extra: AdapterKey[] = unknownKeys(value, keys).map(key => ({ key, optional: true, kind: "text" }))
  const set = (key: string, text: string) => {
    const read = readField(field, Object.entries(writeKey(value, key, text)))
    if (!read.ok) return setError(read.error)
    setError(undefined)
    onCommit(read.value as Record<string, string>)
  }
  const shown = error ?? issues[0]

  return (
    // Indented under the Config or Arguments heading, so its keys read as parts of it rather than the node's own fields.
    <div className="ml-1 flex flex-col border-l border-base-300 pl-3" role="group" aria-label={labelOf(field.key)}>
      {[...keys, ...extra].map(k => (
        <KeyField key={k.key} id={`field-${field.key}-${k.key}`} spec={k} unknown={extra.includes(k)} value={value[k.key] ?? ""} templates={templates} onChange={text => set(k.key, text)} />
      ))}
      {shown && <p className="label whitespace-normal text-error" role="alert">{shown}</p>}
    </div>
  )
}

type KeyProps = { id: string; spec: AdapterKey; unknown: boolean; value: string; templates?: TemplateContext; onChange(text: string): void }

function KeyField({ id, spec, unknown, value, templates, onChange }: KeyProps) {
  const label = labelOf(spec.key)

  return (
    <fieldset className="fieldset">
      <FieldLegend htmlFor={id} label={label} optional={spec.optional} description={spec.description}>
        {unknown && <span className="badge badge-xs badge-warning" title="The adapter doesn't take this key; clear it to remove it">unknown</span>}
      </FieldLegend>
      <KeyWidget id={id} label={label} spec={spec} value={value} templates={templates} onChange={onChange} />
    </fieldset>
  )
}

function KeyWidget({ id, label, spec, value, templates, onChange }: Omit<KeyProps, "unknown"> & { label: string }) {
  if (spec.kind !== "text") {
    const options = spec.kind === "enum" ? spec.options : ["true", "false"]

    // A key may be left unset whether or not it is required, so the record can drop it; validation names a missing required one.
    return <ChoiceInput id={id} label={label} value={value} options={options} none={spec.optional ? "(none)" : "(not set)"} custom={!!templates} context={templates} onChange={onChange} />
  }
  if (templates) return <TemplateEditor id={id} label={label} value={value} context={templates} size="grow" hint={spec.placeholder ?? DEFAULT_HINT} onChange={onChange} />

  return <input id={id} type="text" className="input input-sm w-full font-mono" value={value} placeholder={spec.placeholder} onChange={e => onChange(e.target.value)} />
}
