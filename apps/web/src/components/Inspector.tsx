import { useEffect, useState } from "react"
import { isFailure, RUN_SOURCE, type Flow, type FlowEdge, type FlowNode, type Issue, type OutputCatalog } from "@fl0/graph"
import { api } from "../lib/api.ts"
import type { FlowPatch } from "../lib/draft.ts"
import {
  checkFlowId, checkId, DEFAULT_BRANCH, edgeFields, flowFields, flowIssues, issuesFor, nodeFields, type Field, type FlowField,
} from "../lib/schemaForm.ts"
import { FieldEditor } from "./FieldEditor.tsx"
import { SkillPicker } from "./SkillPicker.tsx"

export type Selection = { kind: "node" | "edge"; id: string }

type Props = {
  flow: Flow
  // From the one validateFlow run in App.
  issues: Issue[]
  // Nothing selected shows the Flow's own settings.
  selection?: Selection
  // The ids of the Flows the server lists, which a new Flow's id must not take.
  flowIds: string[]
  updateFlow(patch: FlowPatch): void
  updateNode(id: string, patch: Partial<FlowNode>): void
  updateEdge(id: string, patch: Partial<FlowEdge>): void
  onSelect(selection: Selection): void
  onClose(): void
}

type Tab = "config" | "output" | "run"

export function Inspector({ flow, issues, selection, flowIds, updateFlow, updateNode, updateEdge, onSelect, onClose }: Props) {
  const [tab, setTab] = useState<Tab>("config")

  if (!selection) return <FlowSettings flow={flow} flowIds={flowIds} issues={flowIssues(issues)} update={updateFlow} />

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

const GROUPS: [FlowField["group"], string][] = [["flow", "Flow"], ["policy", "Policy"], ["workspace", "Workspace"]]

// A Flow is saved once the server has given it a version, and the server files it under that id for good.
function FlowSettings({ flow, flowIds, issues, update }: { flow: Flow; flowIds: string[]; issues: Map<string, string[]>; update(patch: FlowPatch): void }) {
  const saved = flow.version > 0
  const fields = flowFields(flow.workspace)
  const valueOf = (f: FlowField): unknown => {
    if (f.group === "flow") return flow[f.key as "id" | "name"]
    if (f.group === "policy") return flow.policy[f.key as keyof Flow["policy"]]

    return f.key === "workspace" ? flow.workspace.type : (flow.workspace as { branch?: string }).branch
  }
  const commit = (f: FlowField) => (value: unknown) => {
    if (f.group === "flow") return update({ [f.key]: value })
    if (f.group === "policy") return update({ policy: { ...flow.policy, [f.key]: value } })
    if (f.key === "branch") return update({ workspace: { type: "worktree", branch: value as string } })
    if (value === flow.workspace.type) return
    update({ workspace: value === "worktree" ? { type: "worktree", branch: DEFAULT_BRANCH } : { type: "shared" } })
  }

  return (
    <aside className="flex w-96 shrink-0 flex-col border-l border-base-300 bg-base-200" aria-label="Inspector">
      <div className="p-4 pb-2">
        <span className="badge badge-outline badge-sm">flow</span>
        <h2 className="mt-1 truncate text-lg font-bold">{flow.name || flow.id}</h2>
        <p className="text-xs opacity-60">{saved ? `Version ${flow.version}` : "Not saved yet"} · select a node or edge to edit it instead.</p>
      </div>

      {/* A different saved Flow starts the form afresh; a new one keeps its typed text while its id changes. */}
      <div key={saved ? flow.id : "new"} className="flex-1 overflow-y-auto p-4 pt-0">
        {GROUPS.map(([group, title]) => (
          <section key={group} className="mt-2">
            <h3 className="text-sm font-semibold opacity-70">{title}</h3>
            {fields.filter(f => f.group === group).map(f => (
              <FieldEditor
                key={f.key}
                field={f}
                value={valueOf(f)}
                onCommit={commit(f)}
                check={f.key === "id" ? v => checkFlowId(v as string, flow.id, saved, flowIds) : undefined}
                issues={f.key === "id" && !saved && flowIds.includes(flow.id) ? [checkFlowId(flow.id, flow.id, saved, flowIds)!, ...issues.get("id") ?? []] : issues.get(f.key)}
                readOnly={f.key === "id" && saved ? "A saved Flow keeps its id." : undefined}
              />
            ))}
          </section>
        ))}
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

// Fetched once: the adapters' outputs only change when the server restarts.
let catalogOnce: Promise<OutputCatalog> | undefined

// Until it loads, or if it can't, suggestions still cover agents, scripts and gates.
function useCatalog(): OutputCatalog | undefined {
  const [catalog, setCatalog] = useState<OutputCatalog>()
  useEffect(() => {
    let live = true
    catalogOnce ??= api.catalog().catch(() => ({}))
    void catalogOnce.then(c => live && setCatalog(c))

    return () => { live = false }
  }, [])

  return catalog
}

function NodeForm({ tab, flow, node, issues, update, onSelect }: FormProps<FlowNode> & { node: FlowNode }) {
  const fields = nodeFields(node.type)
  const catalog = useCatalog()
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
      templates={field.kind === "template" ? { flow, nodeId: node.id, catalog } : undefined}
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
      {fields.filter(f => f.kind !== "json").map(f => (f.key === "skills" ? <SkillPicker key={f.key} pinned={node.type === "agent" ? node.skills : []} onChange={commit("skills")} issues={issues.get("skills")} /> : editor(f)))}
    </>
  )
}

function EdgeForm({ tab, flow, edge, issues, update, onSelect }: FormProps<FlowEdge> & { edge: FlowEdge }) {
  if (tab === "run") return <LastRun />

  const nodeIds = flow.nodes.map(n => n.id)
  // An edge's ends are node ids, so offer the nodes that exist rather than free text.
  // `on` is a toggle of its own below, since a missing value means "success".
  const fields = edgeFields()
    .filter(f => f.key !== "on")
    .map(f => (f.key === "from" || f.key === "to" ? { ...f, kind: "enum" as const, options: f.key === "from" ? [RUN_SOURCE, ...nodeIds] : nodeIds } : f))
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
      <fieldset className="fieldset">
        <label className="label gap-2 text-sm">
          <input type="checkbox" className="toggle toggle-error toggle-sm" checked={isFailure(edge)} onChange={e => update(edge.id, { on: e.target.checked ? "failure" : undefined })} />
          On failure
        </label>
        <p className="label whitespace-normal">
          {/* One span, so the label's flex layout keeps the sentence on one line rather than a column per part. */}
          <span>
            {edge.from === RUN_SOURCE ? "Taken once, when the run is stopped" : `Taken when ${edge.from} fails`}; <code>output</code> is its reason and kind.
          </span>
        </p>
        {issues.get("on")?.map(m => <p key={m} className="label whitespace-normal text-error" role="alert">{m}</p>)}
      </fieldset>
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
