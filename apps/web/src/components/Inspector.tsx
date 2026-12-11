import { useEffect, useState } from "react"
import { portOf, portsOf, RUN_SOURCE, type Flow, type FlowEdge, type FlowNode, type Issue } from "@fl0/graph"
import { api } from "../lib/api.ts"
import { useCatalog } from "../lib/catalog.ts"
import type { FlowPatch } from "../lib/draft.ts"
import { markdownBlocks, type Span } from "../lib/markdown.ts"
import { flowRuns, newestNodeRun, nodeAttempts, type NodeLog, type NodeLogEntry, type RunSummary } from "../lib/runLog.ts"
import {
  checkFlowId, checkId, DEFAULT_BRANCH, edgeFields, flowFields, flowIssues, issuesFor, nodeFields, type Field, type FlowField,
} from "../lib/schemaForm.ts"
import { FieldEditor } from "./FieldEditor.tsx"
import { ChannelPicker } from "./ChannelPicker.tsx"
import { SkillPicker } from "./SkillPicker.tsx"
import { NodeIcon } from "../nodes/icons.tsx"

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
  const catalog = useCatalog()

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
          <h2 className="mt-1 flex min-w-0 items-center gap-2 text-lg font-bold">
            {selection.kind === "node" && <NodeIcon node={list[index] as FlowNode} catalog={catalog} className="shrink-0" />}
            <span className="min-w-0 truncate">{list[index]!.label || selection.id}</span>
          </h2>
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

  if (tab === "run") return <NodeRun flowId={flow.id} nodeId={node.id} />
  if (tab === "output") {
    const output = fields.find(f => f.key === "output")
    return output
      ? <>{editor(output, true)}<p className="text-xs opacity-60">The agent must answer with JSON that matches this schema; edges read it as <code>output</code>.</p></>
      : <Empty title="No output schema">Only agent nodes declare an output schema.</Empty>
  }

  return (
    <>
      <ItemIssues messages={issues.get("")} />
      {fields.filter(f => f.key !== "output").map(f => {
        if (f.key === "skills") return <SkillPicker key={f.key} pinned={node.type === "agent" ? node.skills : []} onChange={commit("skills")} issues={issues.get("skills")} />
        if (f.kind === "channels" && node.type === "human") return <ChannelPicker key={f.key} flow={flow} nodeId={node.id} channels={node.channels} onChange={commit("channels")} issues={issues.get("channels")} />

        return editor(f)
      })}
    </>
  )
}

function EdgeForm({ tab, flow, edge, issues, update, onSelect }: FormProps<FlowEdge> & { edge: FlowEdge }) {
  if (tab === "run") return <LastRun />

  const nodeIds = flow.nodes.map(n => n.id)
  const source = edge.from === RUN_SOURCE ? RUN_SOURCE : flow.nodes.find(n => n.id === edge.from)?.type
  // An edge's ends are node ids, so offer the nodes that exist rather than free text.
  const fields = edgeFields().map(f =>
    f.key === "from" || f.key === "to" ? { ...f, kind: "enum" as const, options: f.key === "from" ? [RUN_SOURCE, ...nodeIds] : nodeIds } : f,
  )
  const commit = (key: string) => (value: unknown) => {
    update(edge.id, { [key]: value } as Partial<FlowEdge>)
    if (key === "id") onSelect({ kind: "edge", id: value as string })
  }

  return (
    <>
      <ItemIssues messages={issues.get("")} />
      {/* The port is the handle the edge was drawn from, so it changes by redrawing the edge, not here. */}
      <p className="text-sm">leaves from: <code>{portOf(edge, flow) ?? "?"}</code>{edge.guessed && " (guessed)"}</p>
      <ItemIssues messages={issues.get("port")} />
      {/* `on` is no longer a field, but validation still refuses a node's old failure edge there. */}
      <ItemIssues messages={issues.get("on")} />
      {edge.guessed && <SettlePort ports={source ? portsOf(source).map(p => p.id) : []} settle={port => update(edge.id, { port, guessed: undefined })} />}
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
      {edge.from === RUN_SOURCE && (
        <p className="label whitespace-normal">
          {/* One span, so the label's flex layout keeps the sentence on one line rather than a column per part. */}
          <span>
            Taken once, when the run is stopped or a node fails after its retries; <code>output</code> is its reason and kind.
          </span>
        </p>
      )}
    </>
  )
}

// The upgrade couldn't tell a guessed edge's port from its `when`, so a person says which it is; once settled, it is read-only.
function SettlePort({ ports, settle }: { ports: string[]; settle(port: string): void }) {
  return (
    <div className="flex flex-wrap items-center gap-1 text-sm">
      <span className="opacity-70">It leaves from:</span>
      {ports.map(p => (
        <button key={p} type="button" className="btn btn-xs btn-outline" aria-label={`Leaves from ${p}`} onClick={() => settle(p)}>{p}</button>
      ))}
    </div>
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

// How many of a Flow's newest Runs the tab offers, and reads back through to find one where the node ran.
const RUNS_LISTED = 10

type Loaded =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "none" }
  | { state: "run"; runs: RunSummary[]; run: RunSummary; attempts: NodeLog[] }

// The selected node's logs, or its agent transcript: from the newest Run it ran in, or the Run picked; fetched afresh on selection or refresh.
function NodeRun({ flowId, nodeId }: { flowId: string; nodeId: string }) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" })
  const [refresh, setRefresh] = useState(0)
  const [pickedRun, setPickedRun] = useState<string>()
  const [pickedAttempt, setPickedAttempt] = useState<number>()

  useEffect(() => {
    let live = true
    setLoaded({ state: "loading" })
    void (async (): Promise<Loaded> => {
      const runs = flowRuns(await api.runs(), flowId).slice(0, RUNS_LISTED)
      if (!runs.length) return { state: "none" }

      const read = async (id: string) => (await api.run(id)).events
      const picked = runs.find(r => r.id === pickedRun)
      const found = picked
        ? { run: picked, attempts: nodeAttempts(await read(picked.id), nodeId) }
        : await newestNodeRun(runs, nodeId, read)

      return { state: "run", runs, ...(found ?? { run: runs[0]!, attempts: [] }) }
    })()
      .catch((err: Error): Loaded => ({ state: "error", message: err.message }))
      .then(next => live && setLoaded(next))

    return () => { live = false }
  }, [flowId, nodeId, refresh, pickedRun])

  if (loaded.state === "loading") return <div className="flex justify-center py-12"><span className="loading loading-spinner loading-sm" /></div>
  if (loaded.state === "error") return <div role="alert" className="alert alert-error alert-soft text-sm">Could not load runs: {loaded.message}</div>
  if (loaded.state === "none") return <LastRun />

  const { runs, run, attempts } = loaded
  const latest = runs[0]!
  const index = Math.min(pickedAttempt ?? attempts.length - 1, attempts.length - 1)
  const pick = (id: string) => {
    setPickedRun(id)
    setPickedAttempt(undefined)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-xs">
        <select className="select select-xs min-w-0 flex-1" aria-label="Run" value={run.id} onChange={e => pick(e.target.value)}>
          {runs.map((r, i) => (
            <option key={r.id} value={r.id}>{i === 0 ? "latest · " : ""}{r.id.slice(0, 8)} · {r.status} · {new Date(r.startedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</option>
          ))}
        </select>
        <button type="button" className="btn btn-ghost btn-xs" onClick={() => setRefresh(n => n + 1)}>Refresh</button>
      </div>
      {!pickedRun && run.id !== latest.id && (
        <p className="text-xs opacity-60">From an earlier Run: the latest Run (<code>{latest.id.slice(0, 8)}</code>, {latest.status}) has not reached this node.</p>
      )}
      {attempts.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="opacity-60">Attempt</span>
          <div role="group" aria-label="Attempt" className="join">
            {attempts.map((attempt, i) => (
              <button
                key={i}
                type="button"
                className={i === index ? "join-item btn btn-xs btn-primary" : "join-item btn btn-xs btn-ghost"}
                title={attempt.status.kind}
                aria-pressed={i === index}
                onClick={() => setPickedAttempt(i)}
              >
                {i + 1}
              </button>
            ))}
          </div>
        </div>
      )}
      {attempts.length
        ? <NodeLogView log={attempts[index]!} />
        : <Empty title="Not in this Run">{pickedRun ? "This node did not run in this Run." : `This node did not run in the Flow's last ${runs.length} Runs.`}</Empty>}
    </div>
  )
}

const STATUS_BADGE = { running: "badge badge-info badge-sm", finished: "badge badge-success badge-sm", failed: "badge badge-error badge-sm", waiting: "badge badge-warning badge-sm" }

function NodeLogView({ log }: { log: NodeLog }) {
  const { status } = log
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className={STATUS_BADGE[status.kind]}>{status.kind}</span>
        {status.kind === "failed" && <span className="text-error">{status.reason}</span>}
        {status.kind === "waiting" && <span className="opacity-70">until {new Date(status.until).toLocaleString()}</span>}
        {log.costUsd > 0 && <span className="opacity-70">${log.costUsd.toFixed(2)}</span>}
      </div>
      {log.entries.length === 0
        ? <p className="text-sm opacity-60">Nothing logged.</p>
        : <div className="flex flex-col gap-2">{log.entries.map((entry, i) => <LogEntry key={i} entry={entry} />)}</div>}
    </>
  )
}

function LogEntry({ entry }: { entry: NodeLogEntry }) {
  switch (entry.kind) {
    case "text":
      return <Markdown text={entry.text} />
    case "tool":
      return (
        <details className="group text-xs">
          <summary className="flex cursor-pointer list-none items-center gap-1 font-mono font-semibold [&::-webkit-details-marker]:hidden">
            <span className="inline-block group-open:rotate-90">▸</span>{entry.tool}
          </summary>
          <pre className="bg-base-200 rounded-box mt-1 overflow-x-auto p-2 whitespace-pre-wrap break-all">{entry.input}</pre>
        </details>
      )
    case "tool-result":
      return (
        <div className="text-xs">
          <span className={entry.error ? "font-mono text-error" : "font-mono opacity-60"}>{entry.error ? "✗" : "↳"} {entry.tool ?? "result"}</span>
          {entry.text.trim()
            ? <pre className={entry.error ? "bg-error/10 rounded-box mt-1 max-h-48 overflow-auto p-2 whitespace-pre-wrap break-all" : "bg-base-200 rounded-box mt-1 max-h-48 overflow-auto p-2 whitespace-pre-wrap break-all"}>{entry.text}</pre>
            : <span className="ml-2 italic opacity-50">(no output)</span>}
        </div>
      )
    case "output":
      return <pre className={entry.stream === "stderr" ? "font-mono text-xs whitespace-pre-wrap break-all text-error" : "font-mono text-xs whitespace-pre-wrap break-all"}>{entry.text}</pre>
  }
}

// Agents answer in markdown; render its common parts rather than show the raw syntax.
function Markdown({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      {markdownBlocks(text).map((block, i) => {
        switch (block.kind) {
          case "para":
            return <p key={i} className="whitespace-pre-wrap"><Spans spans={block.spans} /></p>
          case "heading":
            return <p key={i} className="font-semibold"><Spans spans={block.spans} /></p>
          case "list":
            return block.ordered
              ? <ol key={i} className="list-decimal pl-5">{block.items.map((item, j) => <li key={j}><Spans spans={item} /></li>)}</ol>
              : <ul key={i} className="list-disc pl-5">{block.items.map((item, j) => <li key={j}><Spans spans={item} /></li>)}</ul>
          case "code":
            return <pre key={i} className="bg-base-200 rounded-box overflow-x-auto p-2 font-mono text-xs">{block.text}</pre>
        }
      })}
    </div>
  )
}

function Spans({ spans }: { spans: Span[] }) {
  return spans.map((span, i) => {
    if (span.kind === "strong") return <strong key={i}>{span.text}</strong>
    if (span.kind === "em") return <em key={i}>{span.text}</em>
    if (span.kind === "code") return <code key={i} className="bg-base-200 rounded px-1 font-mono text-xs">{span.text}</code>
    return <span key={i}>{span.text}</span>
  })
}

function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 py-12 text-center">
      <span className="font-semibold">{title}</span>
      <span className="text-sm opacity-60">{children}</span>
    </div>
  )
}
