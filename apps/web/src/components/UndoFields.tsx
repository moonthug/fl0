import { useEffect, useState } from "react"
import { X } from "lucide-react"
import { StoreUndo, type FlowNode, type OutputCatalog } from "@fl0/graph"
import { inputSchemaOf } from "../lib/adapterForm.ts"
import { descriptionOf, type Field } from "../lib/schemaForm.ts"
import { undoContext, type TemplateContext } from "../lib/templateSuggest.ts"
import { AdapterFields } from "./AdapterFields.tsx"
import { ChoiceInput } from "./ChoiceInput.tsx"
import { FieldEditor } from "./FieldEditor.tsx"
import { FieldLegend } from "./FieldLegend.tsx"

type Undo = NonNullable<Extract<FlowNode, { type: "store" }>["undo"]>

type Props = {
  node: Extract<FlowNode, { type: "store" }>
  catalog?: OutputCatalog
  // The store's args field, whose record-of-strings schema the undo's args share.
  args: Field
  templates: TemplateContext
  issues?: string[]
  onChange(undo: Undo | undefined): void
}

// Folded by default, as most store Nodes have nothing to take back; its args read the Node's own output, as the undo runs after it.
export function UndoFields({ node, catalog, args, templates, issues = [], onChange }: Props) {
  const { undo } = node
  const ops = Object.keys(catalog?.[node.adapter]?.ops ?? {})
  const schema = undo && inputSchemaOf(catalog, node.adapter, undo.op, "ops")
  const argsField: Field = { ...args, key: "undoArgs", description: descriptionOf(StoreUndo.shape.args) }

  // Opened when validation flags the undo, so its message isn't hidden; never folded because the issue went away, as a half-typed template comes and goes.
  const [open, setOpen] = useState(issues.length > 0)
  useEffect(() => {
    if (issues.length) setOpen(true)
  }, [issues.length])

  return (
    <details data-testid="undo" className="border-t border-base-300 pt-2" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="flex cursor-pointer items-center gap-1 text-sm font-semibold">
        ↶ Undo <span className="font-mono font-normal opacity-60">{undo?.op ?? "none"}</span>
        <span className="ml-auto text-xs font-normal opacity-50">optional</span>
      </summary>
      <fieldset className="fieldset">
        <FieldLegend
          htmlFor="field-undo-op"
          label="Op"
          description={descriptionOf(StoreUndo.shape.op)}
          end={undo && <button type="button" className="btn btn-ghost btn-xs" aria-label="Clear undo" title="Clear undo" onClick={() => onChange(undefined)}><X size={12} aria-hidden /></button>}
        />
        <ChoiceInput id="field-undo-op" label="Undo op" value={undo?.op ?? ""} options={ops} none="(none)" onChange={op => onChange(op ? { op, args: {} } : undefined)} />
      </fieldset>
      {/* With no schema for the op (unknown, or the catalog not loaded yet), its args stay editable as plain rows, as the Node's own args do. */}
      {undo && (schema
        ? (
          <fieldset className="fieldset">
            <FieldLegend label="Arguments" description={descriptionOf(StoreUndo.shape.args)} />
            <AdapterFields field={argsField} value={undo.args} schema={schema} templates={undoContext(templates)} onCommit={value => onChange({ ...undo, args: value })} />
          </fieldset>
        )
        : <FieldEditor field={argsField} value={undo.args} templates={undoContext(templates)} onCommit={value => onChange({ ...undo, args: (value as Record<string, string> | undefined) ?? {} })} />)}
      {issues.map(m => <p key={m} className="label whitespace-normal text-error" role="alert">{m}</p>)}
      <p className="mt-1 text-xs opacity-60">Runs if the Run fails or is stopped after this Node.</p>
    </details>
  )
}
