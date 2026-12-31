import { manualInputs, parseTriggerInput, RESERVED_KEYS, RETRY_TYPES, triggerSchemaOf, type Flow, type JsonSchema, type OutputCatalog, type TriggerInput } from "@fl0/graph"
import { Play, Plus, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { api, type RunLimits } from "../lib/api.ts"
import { formatRoute } from "../lib/route.ts"
import { InfoTip } from "./InfoTip.tsx"

export type TriggerField = { key: string; type?: string; required?: boolean; default?: string; description?: string }

// The trigger's fields: a manual trigger's declared inputs, then those its adapter's schema declares, with their types, then any other the Flow's {{trigger.…}} templates read.
export function triggerFields(flow: Flow, outputs?: OutputCatalog): TriggerField[] {
  const declared = manualInputs(flow).map(({ key, type, required, default: value, description }) => ({ key, type, required, ...(value !== undefined && { default: value }), ...(description && { description }) }))
  const known = [...declared, ...flow.nodes.flatMap(n => leaves(triggerSchemaOf(n, outputs)))]
  const read = [...JSON.stringify(flow).matchAll(/\{\{\s*trigger\.([\w.-]+)\s*\}\}/g)].map(m => m[1] as string)
  // A template reading a whole object, such as {{trigger.issue}}, is already covered by its known fields.
  // A declared object input covers what is read inside it, such as {{trigger.issue.key}}; any other type leaves that field asked for.
  const extra = read.filter(k => !known.some(f => f.key === k || f.key.startsWith(`${k}.`)) && !declared.some(d => d.type === "object" && k.startsWith(`${d.key}.`))).map(key => ({ key }))
  const seen = new Set<string>()

  return [...known, ...extra].filter(f => !seen.has(f.key) && seen.add(f.key))
}

export const triggerKeys = (flow: Flow, outputs?: OutputCatalog) => triggerFields(flow, outputs).map(f => f.key)

// The dotted paths to a schema's scalar fields, each with the type it declares.
function leaves(schema: JsonSchema | undefined, prefix = ""): TriggerField[] {
  const shape = schema && typeof schema === "object" ? (schema as { properties?: Record<string, JsonSchema>; type?: unknown }) : undefined
  if (!shape?.properties) return prefix ? [{ key: prefix, ...(typeof shape?.type === "string" && { type: shape.type }) }] : []

  return Object.entries(shape.properties).flatMap(([k, s]) => leaves(s, prefix ? `${prefix}.${k}` : k))
}

// A typed value as its input or schema declares it, so a Run started here gets what its Adapter would send; a string when no type is known.
export function triggerValue(raw: string, type: string | undefined): { value: unknown } | { error: string } {
  switch (type) {
    case "integer": {
      const typed = parseTriggerInput(raw, "number")
      return "value" in typed && Number.isInteger(typed.value) ? typed : { error: "takes a whole number" }
    }
    case "array": {
      let v: unknown
      try { v = JSON.parse(raw) } catch { v = undefined }
      return Array.isArray(v) ? { value: v } : { error: 'takes a JSON list, such as ["a", "b"]' }
    }
    default:
      return parseTriggerInput(raw, type as TriggerInput["type"] | undefined)
  }
}

// Why the Flow can't be started from the canvas, or undefined when it can.
export function startBlock({ issues, dirty }: { issues: number; dirty: boolean }): string | undefined {
  if (issues > 0) return `Fix the Flow's ${issues} ${issues === 1 ? "issue" : "issues"} before starting a Run`
  if (dirty) return "Save the Flow before starting a Run"

  return undefined
}

// Dotted keys become nested objects, so issue.key reaches {{trigger.issue.key}}; empty values and ones that don't fit their type are left out.
function triggerOf(rows: ReturnType<typeof asField>[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const row of rows) {
    const { key } = row
    if (!key.trim() || row.value === "") continue
    const typed = triggerValue(row.value, row.type)
    if (!("value" in typed)) continue
    const { value } = typed
    const path = key.trim().split(".")
    // A typed key like __proto__.x would otherwise write to every object's prototype.
    if (path.some(p => RESERVED_KEYS.includes(p))) continue
    let at = out
    for (const part of path.slice(0, -1)) {
      const own = Object.hasOwn(at, part) ? at[part] : undefined
      at = (at[part] = typeof own === "object" && own !== null ? own : {}) as Record<string, unknown>
    }
    at[path.at(-1) as string] = value
  }

  return out
}

type Row = { key: string; value: string; required?: boolean }

// A row as the field its key names now, so a renamed or re-added key keeps the type it declares.
function asField(row: Row, fields: TriggerField[]) {
  const key = row.key.trim()
  const field = fields.find(f => f.key === key)
  const declared = field?.required !== undefined
  // A declared boolean's toggle shows off, so off is its value until switched: false is given without a click.
  const value = row.value === "" && declared && field?.type === "boolean" ? "false" : row.value

  return { ...row, value, type: field?.type, description: field?.description, declared }
}

type Props = { flow: Flow; blocked?: string; outputs?: OutputCatalog; className?: string }

// Starts a Run of the saved Flow with trigger data and optional limits, then opens it.
// What the Flow sets, or "none" when it sets nothing, so a hint never reads as a bare "$".
const flowUsd = (usd: number | undefined, $ = "$") => (usd === undefined ? "none" : `${$}${usd}`)

// A Subflow on workspace: inherit has no workspace of its own until a parent runs it.
export const INHERIT_BLOCK = "A Subflow on workspace: inherit runs only from a parent's subflow Node"

export function StartRunButton({ flow, blocked: given, outputs, className = "btn btn-sm btn-success" }: Props) {
  const [open, setOpen] = useState(false)
  const subflow = flow.kind === "subflow"
  const blocked = given ?? (subflow && flow.workspace?.type === "inherit" ? INHERIT_BLOCK : undefined)

  return (
    <>
      {/* A disabled button gets no hover, so the reason sits on a wrapper. */}
      <span title={blocked ?? (subflow ? "Run this Subflow on its own, with inputs you give" : "Start a Run of this Flow")} className="inline-flex shrink-0">
        <button type="button" className={className} disabled={blocked !== undefined} onClick={() => setOpen(true)}>
          <Play size={12} aria-hidden />{subflow ? "Test run" : "Start Run"}
        </button>
      </span>
      {open && <StartDialog flow={flow} outputs={outputs} onClose={() => setOpen(false)} />}
    </>
  )
}

const LIMIT_ROW = "grid grid-cols-[7rem_1fr_1fr] items-center gap-2"

function StartDialog({ flow, outputs, onClose }: { flow: Flow; outputs?: OutputCatalog; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const fields = useMemo(() => triggerFields(flow, outputs), [flow, outputs])
  const [entered, setRows] = useState<Row[]>(() => fields.map(f => ({ key: f.key, value: f.default ?? "", required: f.required })))
  const rows = entered.map(r => asField(r, fields))
  const agents = flow.nodes.filter(n => n.type === "agent")
  // Only the types the engine retries take attempts.
  const retriable = flow.nodes.filter(n => RETRY_TYPES.includes(n.type))
  const [runBudget, setRunBudget] = useState("")
  const [budgetNode, setBudgetNode] = useState(agents[0]?.id ?? "")
  const [nodeBudget, setNodeBudget] = useState("")
  const [triesNode, setTriesNode] = useState(retriable.find(n => "retry" in n && n.retry)?.id ?? retriable[0]?.id ?? "")
  const [tries, setTries] = useState("")
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  const nodeOf = (id: string) => flow.nodes.find(n => n.id === id) as (Flow["nodes"][number] & { budgetUsd?: number; retry?: { maxAttempts?: number } }) | undefined
  const setRow = (i: number, row: Partial<Row>) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, ...row } : r)))

  const given = rows.filter(r => r.key.trim() !== "" && r.value !== "")
  const misfits = [
    ...rows.flatMap(r => {
      const typed = r.value === "" ? undefined : triggerValue(r.value, r.type)
      return typed && "error" in typed ? [`${r.key.trim()} ${typed.error}`] : []
    }),
    // Rows that land on the same path would send whichever comes last, past its declared type.
    ...given.filter((r, i) => given.findIndex(o => o.key.trim() === r.key.trim()) !== i).map(r => `${r.key.trim()} is given twice`),
    ...given.flatMap(r => rows.filter(d => d.declared && d.type !== "object" && r.key.trim().startsWith(`${d.key.trim()}.`)).map(d => `${r.key.trim()} writes over input ${d.key.trim()}`)),
  ]

  // A required input's row may not be emptied or renamed away.
  const missing = rows.filter(r => r.required && r.value === "").map(r => r.key)

  const submit = async () => {
    if (misfits.length || missing.length) return
    const nodes: NonNullable<RunLimits["nodes"]> = {}
    if (nodeBudget !== "" && budgetNode) nodes[budgetNode] = { budgetUsd: Number(nodeBudget) }
    if (tries !== "" && triesNode) nodes[triesNode] = { ...nodes[triesNode], maxAttempts: Number(tries) }
    const limits: RunLimits = { ...(runBudget !== "" && { budgetUsd: Number(runBudget) }), ...(Object.keys(nodes).length > 0 && { nodes }) }
    setSending(true)
    setError(undefined)
    const result = await api
      .start(flow.id, { trigger: triggerOf(rows), ...(Object.keys(limits).length > 0 && { limits }) })
      .catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }))
    setSending(false)
    if (!result.ok) return setError(result.error)
    location.hash = formatRoute({ page: "runs", runId: result.runId })
    onClose()
  }

  return (
    <dialog ref={dialog} className="modal" onClose={onClose} aria-label="Start a Run">
      <form className="modal-box flex max-w-lg flex-col gap-3 text-left text-base font-normal text-base-content" onSubmit={e => (e.preventDefault(), void submit())}>
        <div className="flex items-center gap-2">
          <Play size={16} aria-hidden />
          <h3 className="text-lg font-bold">{flow.kind === "subflow" ? "Test run" : "Start a Run"} of {flow.id}</h3>
          {"version" in flow && flow.version !== undefined && <span className="badge badge-sm badge-neutral">v{String(flow.version)}</span>}
          <span className="flex-1" />
          <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label="Close" onClick={onClose}><X size={16} aria-hidden /></button>
        </div>

        <p className="text-sm font-semibold">Trigger data <span className="text-xs font-normal text-base-content/60">from the trigger's outputs</span></p>
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-2">
            <input className="input input-sm w-0 flex-1 font-mono" aria-label="Key" placeholder="key" value={r.key} readOnly={r.required} onChange={e => setRow(i, { key: e.target.value })} />
            {r.declared && r.type === "boolean"
              ? <span className="flex w-0 flex-1 items-center"><input type="checkbox" className="toggle toggle-sm" aria-label={`Value of ${r.key}`} checked={r.value === "true"} onChange={e => setRow(i, { value: String(e.target.checked) })} /></span>
              : <input className="input input-sm w-0 flex-1 font-mono" type={r.declared && r.type === "number" ? "number" : "text"} step="any" aria-label={`Value of ${r.key}`} title={r.description} placeholder={`${r.type ?? ""}${r.type ? " · " : ""}${r.required ? "required" : "optional"}`} value={r.value} onChange={e => setRow(i, { value: e.target.value })} />}
            <span className="flex w-14 shrink-0 items-center justify-end gap-1">
            {r.description && <InfoTip label={r.key} text={r.description} />}
            {r.required
              ? <span className="badge badge-warning badge-xs" aria-label={`${r.key} is required`} title="required">*</span>
              : <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label={`Remove ${r.key}`} onClick={() => setRows(rs => rs.filter((_, j) => j !== i))}><X size={14} aria-hidden /></button>}
            </span>
          </div>
        ))}
        <button type="button" className="btn btn-ghost btn-xs self-start" onClick={() => setRows(rs => [...rs, { key: "", value: "" }])}><Plus size={12} aria-hidden />Add field</button>

        <p className="text-sm font-semibold">Limits <span className="text-xs font-normal text-base-content/60">optional · this Run only</span></p>
        <label className="grid grid-cols-[7rem_1fr] items-center gap-2">
          <span className="text-sm font-semibold">Run budget</span>
          <span className="input input-sm w-full">$<input type="number" min={0} step="any" aria-label="Run budget" className="grow" placeholder={flowUsd(flow.policy?.budgetUsd, "")} value={runBudget} onChange={e => setRunBudget(e.target.value)} /><span className="text-xs text-base-content/60">Flow: {flowUsd(flow.policy?.budgetUsd)}</span></span>
        </label>
        {agents.length > 0 && (
          <div className={LIMIT_ROW}>
            <span className="text-sm font-semibold">Node budget</span>
            <select className="select select-sm" aria-label="Node budget Node" value={budgetNode} onChange={e => setBudgetNode(e.target.value)}>
              {agents.map(n => <option key={n.id} value={n.id}>{n.label || n.id}</option>)}
            </select>
            <span className="input input-sm w-full">$<input type="number" min={0} step="any" aria-label="Node budget" className="grow" placeholder={flowUsd(nodeOf(budgetNode)?.budgetUsd, "")} value={nodeBudget} onChange={e => setNodeBudget(e.target.value)} /><span className="text-xs text-base-content/60">Flow: {flowUsd(nodeOf(budgetNode)?.budgetUsd)}</span></span>
          </div>
        )}
        {retriable.length > 0 && (
          <div className={LIMIT_ROW}>
            <span className="text-sm font-semibold">Attempts</span>
            <select className="select select-sm" aria-label="Attempts Node" value={triesNode} onChange={e => setTriesNode(e.target.value)}>
              {retriable.map(n => <option key={n.id} value={n.id}>{n.label || n.id}</option>)}
            </select>
            <span className="input input-sm w-full"><input type="number" min={1} step={1} aria-label="Attempts" className="grow" placeholder={String(nodeOf(triesNode)?.retry?.maxAttempts ?? 1)} value={tries} onChange={e => setTries(e.target.value)} /><span className="text-xs text-base-content/60">Flow: {nodeOf(triesNode)?.retry?.maxAttempts ?? 1}</span></span>
          </div>
        )}

        {misfits.map(m => <p key={m} className="text-sm text-error">{m}</p>)}
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
        <div className="flex items-center gap-2">
          <button type="submit" className="btn btn-sm btn-primary" disabled={sending || misfits.length > 0 || missing.length > 0} title={missing.length ? `Give ${missing.join(", ")}` : undefined}>
            {sending ? <span className="loading loading-spinner loading-xs" aria-hidden /> : <Play size={12} aria-hidden />}Start Run
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>Cancel</button>
          <span className="flex-1" />
          <span className="text-xs text-base-content/60">Opens the new Run</span>
        </div>
      </form>
    </dialog>
  )
}
