import { useMemo, useState } from "react"
import { validateFlow, type Flow, type FlowEdge, type FlowNode } from "@fl0/graph"
import { checkId, edgeFields, issuesFor, nodeFields, type Field } from "../lib/schemaForm.ts"
import { FieldEditor } from "./FieldEditor.tsx"

export type Selection = { kind: "node" | "edge"; id: string }

type Props = {
  flow: Flow
  selection: Selection
  updateNode(id: string, patch: Partial<FlowNode>): void
  updateEdge(id: string, patch: Partial<FlowEdge>): void
  onSelect(selection: Selection): void
  onClose(): void
}

type Tab = "config" | "output" | "run"

export function Inspector({ flow, selection, updateNode, updateEdge, onSelect, onClose }: Props) {
  const [tab, setTab] = useState<Tab>("config")
  const issues = useMemo(() => {
    const result = validateFlow(flow)
    return result.ok ? [] : result.issues
  }, [flow])

  const list = selection.kind === "node" ? flow.nodes : flow.edges
  const index = list.findIndex(item => item.id === selection.id)
  if (index < 0) return null

  const tabs: [Tab, string][] = selection.kind === "node" ? [["config", "Config"], ["output", "Output schema"], ["run", "Last run"]] : [["config", "Config"], ["run", "Last run"]]
  const shown = tabs.some(([t]) => t === tab) ? tab : "config"

  return (
    <aside className="flex w-96 shrink-0 flex-col border-l border-base-300 bg-base-200" aria-label="Inspector">
      <div className="flex items-center justify-between p-4 pb-2">
        <div className="min-w-0">
          <span className="badge badge-outline badge-sm">{selection.kind === "node" ? (list[index] as FlowNode).type : "edge"}</span>
          <h2 className="mt-1 truncate text-lg font-bold">{list[index]!.label || selection.id}</h2>
        </div>
        <button type="button" className="btn btn-ghost btn-sm btn-square" onClick={onClose} aria-label="Close">✕</button>
      </div>

      <div role="tablist" className="tabs tabs-border px-2">
        {tabs.map(([t, name]) => (
          <button key={t} type="button" role="tab" aria-selected={shown === t} className={shown === t ? "tab tab-active" : "tab"} onClick={() => setTab(t)}>{name}</button>
        ))}
      </div>

      {/* Keyed by id so typed-but-invalid text belongs to the item it was typed into. */}
      <div key={`${selection.kind}:${selection.id}`} className="flex-1 overflow-y-auto p-4 pt-2">
        {selection.kind === "node"
          ? <NodeForm tab={shown} flow={flow} node={list[index] as FlowNode} issues={issuesFor(issues, "nodes", list[index]!, index)} update={updateNode} onSelect={onSelect} />
          : <EdgeForm tab={shown} flow={flow} edge={list[index] as FlowEdge} issues={issuesFor(issues, "edges", list[index]!, index)} update={updateEdge} onSelect={onSelect} />}
      </div>
    </aside>
  )
}

type FormProps<T> = {
  tab: Tab
  flow: Flow
  issues: Map<string, string[]>
  update(id: string, patch: Partial<T>): void
  onSelect(selection: Selection): void
}

function NodeForm({ tab, flow, node, issues, update, onSelect }: FormProps<FlowNode> & { node: FlowNode }) {
  const fields = nodeFields(node.type)
  const commit = (key: string) => (value: unknown) => {
    update(node.id, { [key]: value } as Partial<FlowNode>)
    if (key === "id") onSelect({ kind: "node", id: value as string })
  }
  const editor = (field: Field, tall?: boolean) => (
    <FieldEditor
      key={field.key}
      field={field}
      value={(node as Record<string, unknown>)[field.key]}
      onCommit={commit(field.key)}
      check={field.key === "id" ? v => checkId("node", v as string, node.id, flow) : undefined}
      issues={issues.get(field.key)}
      tall={tall}
    />
  )

  if (tab === "run") return <LastRun />
  if (tab === "output") {
    const output = fields.find(f => f.kind === "json")
    return output
      ? <>{editor(output, true)}<p className="text-xs opacity-60">The agent must answer with JSON that matches this schema; edges read it as <code>output</code>.</p></>
      : <Empty title="No output schema">Only agent nodes declare an output schema.</Empty>
  }

  return (
    <>
      <ItemIssues messages={issues.get("")} />
      {fields.filter(f => f.kind !== "json").map(f => editor(f))}
    </>
  )
}

function EdgeForm({ tab, flow, edge, issues, update, onSelect }: FormProps<FlowEdge> & { edge: FlowEdge }) {
  if (tab === "run") return <LastRun />

  const nodeIds = flow.nodes.map(n => n.id)
  // An edge's ends are node ids, so offer the nodes that exist rather than free text.
  const fields = edgeFields().map(f => (f.key === "from" || f.key === "to" ? { ...f, kind: "enum" as const, options: nodeIds } : f))
  const commit = (key: string) => (value: unknown) => {
    update(edge.id, { [key]: value } as Partial<FlowEdge>)
    if (key === "id") onSelect({ kind: "edge", id: value as string })
  }

  return (
    <>
      <ItemIssues messages={issues.get("")} />
      {fields.map(field => (
        <FieldEditor
          key={field.key}
          field={field}
          value={(edge as Record<string, unknown>)[field.key]}
          onCommit={commit(field.key)}
          check={field.key === "id" ? v => checkId("edge", v as string, edge.id, flow) : undefined}
          issues={issues.get(field.key)}
        />
      ))}
    </>
  )
}

function ItemIssues({ messages }: { messages?: string[] }) {
  if (!messages?.length) return null

  return (
    <div role="alert" className="alert alert-warning alert-soft my-2 flex-col items-start text-sm">
      {messages.map(m => <span key={m}>{m}</span>)}
    </div>
  )
}

function LastRun() {
  return <Empty title="No runs yet">When this Flow runs, what happened here in its latest Run shows up in this tab.</Empty>
}

function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 py-12 text-center">
      <span className="font-semibold">{title}</span>
      <span className="text-sm opacity-60">{children}</span>
    </div>
  )
}
