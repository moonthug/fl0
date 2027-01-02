import { Spline } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Edge, FAILURE_OUTPUT, isFailure, manualInputs, RUN_SOURCE, providerOf, ScriptNode, type Flow, type FlowEdge, type FlowNode, type FlowNote, type Issue, type SubflowOutput } from "@fl0/graph"
import { adapterPatch, choicesFor, inputSchemaOf } from "../lib/adapterForm.ts"
import { api } from "../lib/api.ts"
import { useCatalog } from "../lib/catalog.ts"
import { edgeReads, inputContext, outputSchemaIn } from "../lib/templateSuggest.ts"
import { outputsById } from "../lib/subflowOutputs.ts"
import type { FlowSummary } from "../lib/api.ts"
import type { FlowPatch, RestoredFrom } from "../lib/draft.ts"
import { flowRuns, newestNodeRun, nodeAttempts, overrunOf, runLabel, type RunSummary } from "../lib/runLog.ts"
import { isActive } from "../lib/runList.ts"
import {
  checkFlowId, checkId, DEFAULT_BRANCH, descriptionOf, edgeFields, flowFields, flowIssues, issuesFor, labelOf, nodeFields, shownFields, type Field, type FlowField,
} from "../lib/schemaForm.ts"
import { useRunHistory } from "../lib/useRunHistory.ts"
import { AdapterFields } from "./AdapterFields.tsx"
import { CasesEditor } from "./CasesEditor.tsx"
import { ClosePanelButton } from "./ClosePanelButton.tsx"
import { FlowIcon } from "./Logo.tsx"
import { FieldEditor } from "./FieldEditor.tsx"
import { ScriptEditor, type Command } from "./ScriptEditor.tsx"
import { SuggestButton } from "./SuggestButton.tsx"
import { ChannelPicker } from "./ChannelPicker.tsx"
import { InfoTip } from "./InfoTip.tsx"
import { NodeRunLimits } from "./NodeLimits.tsx"
import { NodePanel } from "./NodePanel.tsx"
import { RunHistoryChart } from "./RunHistoryChart.tsx"
import { FieldLegend } from "./FieldLegend.tsx"
import { SkillPicker } from "./SkillPicker.tsx"
import { TriggerInputs } from "./TriggerInputs.tsx"
import { UndoFields } from "./UndoFields.tsx"
import { SubflowMark } from "./SubflowMark.tsx"
import { SubflowNodeFields } from "./SubflowNodeFields.tsx"
import { SubflowOutputs } from "./SubflowOutputs.tsx"
import { TriggerQueue } from "./TriggerQueue.tsx"
import { NodeIcon } from "../nodes/icons.tsx"
import { NoteInspector } from "./NoteInspector.tsx"

export type Selection = { kind: "node" | "edge" | "note"; id: string }

type Props = {
  flow: Flow
  // From the one validateFlow run in App.
  issues: Issue[]
  // Nothing selected shows the Flow's own settings.
  selection?: Selection
  // The ids of the Flows the server lists, which a new Flow's id must not take.
  flowIds: string[]
  // What /api/flows lists, read again by the Editor after each save, for the Subflows a subflow Node may run.
  flows?: FlowSummary[]
  // The old version an open-as-draft put in the draft, so the header says the draft isn't the live file.
  restoredFrom?: RestoredFrom
  updateFlow(patch: FlowPatch): void
  updateNode(id: string, patch: Partial<FlowNode>): void
  updateEdge(id: string, patch: Partial<FlowEdge>): void
  updateNote?(id: string, patch: Partial<FlowNote>): void
  onSelect(selection: Selection): void
  onClose(): void
}

type Tab = "config" | "output" | "run"

export function Inspector({ flow, issues, selection, flowIds, flows = [], restoredFrom, updateFlow, updateNode, updateEdge, updateNote = () => {}, onSelect, onClose }: Props) {
  const [tab, setTab] = useState<Tab>("config")
  // Kept per open Inspector, so outputs set aside in one draft never reach another.
  const setAside = useRef(new Map<string, SubflowOutput[]>())
  // Opening or discarding a restored version replaces the draft, so what was set aside no longer belongs to it.
  useEffect(() => setAside.current.clear(), [restoredFrom])
  const catalog = useCatalog()
  // A Subflow never runs itself, so the open Flow is left out.
  const subflows = flows.filter(f => f.ok && f.kind === "subflow" && f.id !== flow.id)
  // A Flow without kind may still be run by a subflow Node until it is converted (ADR 0031).
  const plainFlows = flows.filter(f => f.ok && f.kind !== "subflow" && f.id !== flow.id)

  if (!selection) return <FlowInspector tab={tab === "run" ? "run" : "config"} setTab={setTab} setAside={setAside.current} flow={flow} flowIds={flowIds} issues={flowIssues(issues)} update={updateFlow} subflows={subflows} onSelect={onSelect} restoredFrom={restoredFrom} onClose={onClose} />

  if (selection.kind === "note") {
    const note = flow.notes?.find(n => n.id === selection.id)
    return note ? <NoteInspector flow={flow} note={note} update={updateNote} onClose={onClose} /> : null
  }

  const list = selection.kind === "node" ? flow.nodes : flow.edges
  const index = list.findIndex(item => item.id === selection.id)
  if (index < 0) return null

  const tabs: [Tab, string][] = selection.kind === "node" ? [["config", "Config"], ["output", "Output schema"], ["run", "Last run"]] : [["config", "Config"], ["run", "Last run"]]
  const shown = tabs.some(([t]) => t === tab) ? tab : "config"

  return (
    <aside className="flex w-[28rem] shrink-0 flex-col border-l border-base-300 bg-base-200" aria-label="Inspector">
      <div className="flex items-center justify-between p-4 pb-2">
        <div className="min-w-0">
          <h2 className="flex min-w-0 items-center gap-2 text-lg font-bold">
            {selection.kind === "node" ? <NodeIcon node={list[index] as FlowNode} catalog={catalog} className="shrink-0" /> : <Spline size={20} aria-hidden className="shrink-0" />}
            <span className="min-w-0 truncate">{list[index]!.label || selection.id}</span>
          </h2>
        </div>
        <ClosePanelButton onClose={onClose} />
      </div>

      <div role="tablist" className="tabs tabs-border px-2">
        {tabs.map(([t, name]) => (
          <button key={t} type="button" role="tab" aria-selected={shown === t} className={shown === t ? "tab tab-active" : "tab"} onClick={() => setTab(t)}>{name}</button>
        ))}
      </div>

      {/* Keyed by id so typed-but-invalid text belongs to the item it was typed into. */}
      <div key={`${selection.kind}:${selection.id}`} className="flex-1 overflow-y-auto p-4 pt-2">
        {selection.kind === "node"
          ? <NodeForm tab={shown} flow={flow} flowIds={flowIds} node={list[index] as FlowNode} issues={issuesFor(issues, "nodes", list[index]!, index)} update={updateNode} onSelect={onSelect} subflows={subflows} plainFlows={plainFlows} />
          : <EdgeForm tab={shown} flow={flow} edge={list[index] as FlowEdge} issues={issuesFor(issues, "edges", list[index]!, index)} update={updateEdge} onSelect={onSelect} subflows={subflows} />}
      </div>
    </aside>
  )
}

const GROUPS: [FlowField["group"], string][] = [["flow", "Flow"], ["policy", "Policy"], ["workspace", "Workspace"]]

const FLOW_TABS: ["config" | "run", string][] = [["config", "Config"], ["run", "Last run"]]

// setAside holds the outputs of a Subflow made a Flow while this Inspector is open, by its id, so switching back restores them.
type FlowProps = { setAside: Map<string, SubflowOutput[]>; flow: Flow; flowIds: string[]; issues: Map<string, string[]>; update(patch: FlowPatch): void; subflows: FlowSummary[]; onSelect(selection: Selection): void }

// Nothing selected is about the Flow as a whole: its settings, and how its Runs have gone.
function FlowInspector({ tab, setTab, restoredFrom, onClose, ...settings }: FlowProps & { tab: "config" | "run"; setTab(tab: Tab): void; restoredFrom?: RestoredFrom; onClose(): void }) {
  const { flow } = settings
  // A Flow is saved once the server has given it a version, and the server files it under that id for good.
  const saved = flow.version > 0

  return (
    <aside className="flex w-[28rem] shrink-0 flex-col border-l border-base-300 bg-base-200" aria-label="Inspector">
      <div className="p-4 pb-2">
        <div className="flex items-center justify-between">
          <h2 className="flex min-w-0 items-center gap-2 text-lg font-bold">
            <FlowIcon className="shrink-0" />
            <span className="min-w-0 truncate">{flow.name || flow.id}</span>
          </h2>
          <ClosePanelButton onClose={onClose} />
        </div>
        <p className="text-xs opacity-60">{restoredFrom ? `Draft from v${restoredFrom.version} · live file is v${flow.version}` : `${saved ? `Version ${flow.version}` : "Not saved yet"} · select a node or edge to edit it instead.`}</p>
      </div>

      <div role="tablist" className="tabs tabs-border px-2">
        {FLOW_TABS.map(([t, name]) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? "tab tab-active" : "tab"} onClick={() => setTab(t)}>{name}</button>
        ))}
      </div>

      {/* A different saved Flow starts the form afresh; a new one keeps its typed text while its id changes. */}
      <div key={saved ? flow.id : "new"} className="flex-1 overflow-y-auto p-4 pt-2">
        {tab === "config" && <FlowSettings {...settings} />}
        {/* An unsaved Flow has never run, and its id may still be another Flow's. */}
        {tab === "run" && (saved ? <FlowRuns flowId={flow.id} /> : <NoFlowRuns />)}
      </div>
    </aside>
  )
}

function NoFlowRuns() {
  return <Empty title="No runs yet">Once this Flow has finished Runs, what each cost and how long it took is charted here.</Empty>
}

// The Flow's finished Runs over time, read afresh each time the tab is opened.
function FlowRuns({ flowId }: { flowId: string }) {
  const history = useRunHistory(flowId)

  if (history.state === "loading") return <div className="flex justify-center py-12"><span className="loading loading-spinner loading-sm" /></div>
  if (history.state === "error") return <div role="alert" className="alert alert-error alert-soft text-sm">Could not load runs: {history.message}</div>
  if (history.state === "none") return <NoFlowRuns />

  return <RunHistoryChart points={history.points} />
}

function FlowSettings({ setAside, flow, flowIds, issues, update, subflows, onSelect }: FlowProps) {
  const catalog = useCatalog()
  const saved = flow.version > 0
  const fields = flowFields(flow.workspace)
  const valueOf = (f: FlowField): unknown => {
    if (f.group === "flow") return flow[f.key as "id" | "name" | "runTitle"]
    if (f.group === "policy") return flow.policy[f.key as keyof Flow["policy"]]

    return f.key === "workspace" ? flow.workspace.type : (flow.workspace as Partial<Record<string, string>>)[f.key]
  }
  const commit = (f: FlowField) => (value: unknown) => {
    if (f.group === "flow") return update({ [f.key]: value })
    if (f.group === "policy") return update({ policy: { ...flow.policy, [f.key]: value } })
    if (f.key !== "workspace") return update({ workspace: { ...flow.workspace, [f.key]: value } as Flow["workspace"] })
    if (value === flow.workspace.type) return
    update({ workspace: value === "worktree" ? { type: "worktree", branch: DEFAULT_BRANCH } : { type: value === "inherit" ? "inherit" : "shared" } })
  }

  const subflow = flow.kind === "subflow"
  // A Flow has no parent to inherit a workspace from, so it gets a shared one; its outputs wait in case it becomes a Subflow again.
  const toFlow = () => {
    setAside.set(flow.id, flow.outputs ?? [])
    update({ kind: undefined, outputs: undefined, ...(flow.workspace.type === "inherit" && { workspace: { type: "shared" } }) })
  }
  const trigger = flow.nodes.find(n => n.type === "trigger" && n.source === "manual")
  const inputs = manualInputs(flow)
  // Validate's paths inside outputs, such as "1.value", so each row shows its own.
  const outputIssues = new Map([...issues].flatMap(([path, m]) => (path === "outputs" ? [["", m] as const] : path.startsWith("outputs.") ? [[path.slice(8), m] as const] : [])))

  return (
    <>
      <section className="mt-2">
        <fieldset className="fieldset">
          <legend className="fieldset-legend">Kind</legend>
          <div role="group" className="join">
            <button type="button" className={`btn join-item btn-xs ${subflow ? "btn-ghost" : "btn-primary"}`} aria-pressed={!subflow} aria-label="Flow" onClick={() => subflow && toFlow()}>Flow</button>
            <button type="button" className={`btn join-item btn-xs gap-1 ${subflow ? "border-node-subflow bg-node-subflow/15 text-node-subflow" : "btn-ghost"}`} aria-pressed={subflow} aria-label="Subflow" onClick={() => !subflow && update({ kind: "subflow", outputs: flow.outputs ?? setAside.get(flow.id) ?? [] })}><SubflowMark className="size-3" />Subflow</button>
          </div>
          <p className="label whitespace-normal">{subflow ? "Run only by another Flow's subflow Node, or a Test run." : "Started by its trigger."}</p>
          {issues.get("kind")?.map(m => <p key={m} className="label whitespace-normal text-error" role="alert">{m}</p>)}
        </fieldset>
        {subflow && (
          <fieldset data-inputs-summary className="fieldset">
            <legend className="fieldset-legend">Inputs</legend>
            <div className="flex flex-wrap items-center gap-1 text-xs">
              {inputs.length ? inputs.map(i => <span key={i.key} className="rounded bg-base-300 px-1.5 font-mono">{i.key}{i.required && "*"}: {i.type}</span>) : <span className="opacity-60">None declared.</span>}
            </div>
            {trigger
              ? <button type="button" className="link link-primary self-start text-xs" aria-label="Edit inputs on the trigger" onClick={() => onSelect({ kind: "node", id: trigger.id })}>Edit on the trigger “{trigger.label || trigger.id}”</button>
              : <p className="label text-error">A Subflow needs a manual trigger for its inputs.</p>}
          </fieldset>
        )}
        {subflow && <SubflowOutputs flow={flow} catalog={catalog} subflowOutputs={outputsById(subflows)} issues={outputIssues} onChange={outputs => update({ outputs })} />}
      </section>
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
              // No node is being edited: the branch, the base and the Run's title are filled in before any runs.
              templates={f.templated ? { flow, nodeId: "", catalog, branch: true } : undefined}
              readOnly={f.key === "id" && saved ? "A saved Flow keeps its id." : undefined}
            />
          ))}
        </section>
      ))}
    </>
  )
}

type FormProps<T> = {
  tab: Tab
  flow: Flow
  issues: Map<string, string[]>
  update(id: string, patch: Partial<T>): void
  onSelect(selection: Selection): void
}

function NodeForm({ tab, flow, flowIds, node, issues, update, onSelect, subflows, plainFlows }: FormProps<FlowNode> & { node: FlowNode; flowIds: string[]; subflows: FlowSummary[]; plainFlows: FlowSummary[] }) {
  const catalog = useCatalog()
  // Keys with a list to pick from, such as an adapter's events, become selects.
  const fields = nodeFields(node.type).map(f => {
    const options = choicesFor(node, f.key, catalog, flowIds)

    // The model box suggests the models of the provider the node runs on.
    if (node.type === "agent" && f.key === "model") return { ...f, options: [...providerOf(node).models] }

    return options ? { ...f, kind: "enum" as const, options } : f
  })
  const templates = { flow, nodeId: node.id, catalog, subflowOutputs: outputsById(subflows) }
  const contextOf = (field: Field) => {
    if (node.type === "subflow" && field.key === "input") return inputContext(templates, node.each)

    return field.templated || field.kind === "expression" ? templates : undefined
  }
  const commit = (key: string) => (value: unknown) => {
    update(node.id, (key === "adapter" ? adapterPatch(node, value as string | undefined, catalog) : { [key]: value }) as Partial<FlowNode>)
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
      templates={contextOf(field)}
    />
  )
  // A trigger's config and a store's args get a field per key once the catalog says what the adapter takes.
  const adapterInput = (field: Field) => {
    const trigger = node.type === "trigger"
    const schema = trigger ? inputSchemaOf(catalog, node.adapter, node.event, "triggers") : node.type === "store" ? inputSchemaOf(catalog, node.adapter, node.op, "ops") : undefined
    if (!schema) return editor(field)

    return (
      <fieldset key={field.key} className="fieldset">
        <FieldLegendFor field={field} />
        <AdapterFields
          field={field}
          value={(node as { config?: Record<string, string>; args?: Record<string, string> })[field.key as "config" | "args"]}
          schema={schema}
          templates={trigger ? undefined : templates}
          issues={issues.get(field.key)}
          onCommit={commit(field.key)}
        />
      </fieldset>
    )
  }

  // Shell, script and cmd are one command, edited together so switching form is one undo step.
  const commandInput = (command: Command) => {
    const messages = [...COMMAND_KEYS].flatMap(key => issues.get(key) ?? [])

    return (
      <fieldset key="command" className="fieldset">
        <FieldLegend htmlFor="field-shell" label="Command" description={descriptionOf(command.cmd ? ScriptNode.shape.cmd : ScriptNode.shape.script)}>
          {command.cmd
            ? <SuggestButton type={node.type} field="cmd" value={command.cmd} context={templates} onAccept={cmd => update(node.id, { cmd } as Partial<FlowNode>)} />
            : <SuggestButton type={node.type} field="script" value={command.script ?? ""} context={templates} onAccept={script => update(node.id, { script } as Partial<FlowNode>)} />}
        </FieldLegend>
        <ScriptEditor id="field-shell" command={command} context={templates} error={messages[0]} change={patch => update(node.id, patch as Partial<FlowNode>)} />
        {messages[0] && <p className="label whitespace-normal text-error" role="alert">{messages[0]}</p>}
      </fieldset>
    )
  }

  if (tab === "run") return <NodeRun flow={flow} nodeId={node.id} label={node.label || node.id} type={node.type} />
  if (tab === "output") {
    const output = fields.find(f => f.key === "output")
    return output
      ? <>{editor(output, true)}<p className="text-xs opacity-60">The agent must answer with JSON that matches this schema; edges read it as <code>output</code>.</p></>
      : <Empty title="No output schema">Only agent nodes declare an output schema.</Empty>
  }

  const shown = shownFields(node, fields, issues).filter(f => f.key !== "output")

  return (
    <>
      <ItemIssues messages={issues.get("")} />
      {shown.filter(f => !POSITION.has(f.key)).map(f => {
        if (f.key === "skills") return <SkillPicker key={f.key} pinned={node.type === "agent" ? node.skills : []} onChange={commit("skills")} issues={issues.get("skills")} description={f.description} />
        if (f.kind === "cases" && node.type === "decision") return <CasesEditor key={f.key} cases={node.cases ?? []} onChange={commit("cases")} templates={templates} issues={issues.get("cases")} description={f.description} />
        if (f.kind === "channels" && node.type === "human") return <ChannelPicker key={f.key} flow={flow} nodeId={node.id} channels={node.channels} onChange={commit("channels")} issues={issues.get("channels")} description={f.description} />
        if ((node.type === "trigger" && f.key === "config") || (node.type === "store" && f.key === "args")) return adapterInput(f)
        if (node.type === "store" && f.key === "undo") {
          return <UndoFields key={`undo-${node.id}`} node={node} catalog={catalog} args={fields.find(a => a.key === "args")!} templates={templates} issues={issues.get("undo")} onChange={undo => update(node.id, { undo } as Partial<FlowNode>)} />
        }
        if ((node.type === "script" || node.type === "gate") && COMMAND_KEYS.has(f.key)) return f.key === "shell" ? commandInput(node) : null
        if (f.kind === "inputs" && node.type === "trigger") return <TriggerInputs key={f.key} flow={flow} inputs={node.inputs} issues={issuesWithin(issues, "inputs")} onChange={commit("inputs")} />
        if (node.type === "subflow" && f.key === "flow") {
          return <SubflowNodeFields key={f.key} node={node} subflows={subflows} plainFlows={plainFlows} templates={inputContext(templates, node.each)} issues={issues.get("flow")} onChange={patch => update(node.id, patch)} />
        }
        if (node.type === "subflow" && f.key === "input") {
          // The Input form already names a missing or undeclared key on its row, so validate's words for it would say it twice.
          const others = issues.get("input")?.filter(m => !/ (needs|doesn't declare) input /.test(m))
          return others?.length ? <ItemIssues key={f.key} messages={others} /> : null
        }

        return editor(f)
      })}

      {/* A node's position is one thing, so x and y share a line. */}
      <div className="grid grid-cols-2 gap-3">{shown.filter(f => POSITION.has(f.key)).map(f => editor(f))}</div>
      {/* The server reads only a saved Flow, and answers null for a trigger with no queue, so the panel hides itself. */}
      {node.type === "trigger" && node.source === "adapter" && flow.version > 0 && <TriggerQueue flowId={flow.id} nodeId={node.id} />}
    </>
  )
}

const POSITION = new Set(["x", "y"])
const COMMAND_KEYS = new Set(["shell", "script", "cmd"])

function EdgeForm({ tab, flow, edge, issues, update, onSelect, subflows }: FormProps<FlowEdge> & { edge: FlowEdge; subflows: FlowSummary[] }) {
  const catalog = useCatalog()
  if (tab === "run") return <LastRun />

  // As the engine weighs a `when`: `output` is what the source finished with, or { reason, kind } on an error edge.
  const source = flow.nodes.find(n => n.id === edge.from.node)
  const subflowOutputs = outputsById(subflows)
  const output = { schema: isFailure(edge) ? FAILURE_OUTPUT : source && outputSchemaIn({ catalog, subflowOutputs }, source) }
  const templates = { flow, nodeId: edge.from.node, catalog, nodes: edgeReads(flow, edge.from.node), output, subflowOutputs }
  const nodeIds = flow.nodes.map(n => n.id)
  // An edge's ends are node ids, so offer the nodes that exist rather than free text.
  const fields = edgeFields().map(f =>
    f.key === "from" || f.key === "to" ? { ...f, kind: "enum" as const, options: f.key === "from" ? [RUN_SOURCE, ...nodeIds] : nodeIds } : f,
  )
  const commit = (key: string) => (value: unknown) => {
    const end = key === "from" || key === "to"
    update(edge.id, { [key]: end ? { ...edge[key], node: value } : value } as Partial<FlowEdge>)
    if (key === "id") onSelect({ kind: "edge", id: value as string })
  }

  return (
    <>
      <ItemIssues messages={issues.get("")} />
      {/* The port is the handle the edge was drawn from, so it changes, and a guessed one settles, by redrawing the edge. */}
      <p className="flex items-center gap-1 text-sm">
        <span>leaves from: <code>{edge.from.port}</code>{edge.guessed && " (guessed)"}</span>
        <InfoTip label="Leaves from" text={edge.from.node === RUN_SOURCE ? RUN_EDGE : descriptionOf(Edge.shape.from.shape.port)} />
      </p>
      <ItemIssues messages={issues.get("from.port")} />
      <ItemIssues messages={issues.get("to.port")} />
      {/* `on` is no longer a field, but validation still refuses a node's old failure edge there. */}
      <ItemIssues messages={issues.get("on")} />
      {fields.map(field => (
        <FieldEditor
          key={field.key}
          field={field}
          value={field.key === "from" || field.key === "to" ? edge[field.key].node : (edge as Record<string, unknown>)[field.key]}
          onCommit={commit(field.key)}
          check={field.key === "id" ? v => checkId("edge", v as string, edge.id, flow) : undefined}
          issues={issues.get(field.key)}
          templates={field.kind === "expression" ? templates : undefined}
        />
      ))}
    </>
  )
}

// What the run's error port means, which no schema field describes since `run` is not a node.
const RUN_EDGE = [
  "Taken once, when the run's budget runs out, a loop reaches its limit, or a node fails after its retries.",
  "Its `output` is `{ reason, kind }`; `kind` is the node's cause, such as `script`, `adapter` or `adapter:refused`, or `run:budget` or `run:max_traversals`.",
  "Later nodes read `{{run.failure.reason}}`. A `when` such as `$exists(nodes.pr.output.number)` takes it only once that node has finished.",
].join("\n")

// Issues on a list field or any of its items, such as inputs.1.key.
function issuesWithin(issues: Map<string, string[]>, key: string): string[] | undefined {
  const found = [...issues].flatMap(([k, m]) => (k === key || k.startsWith(`${key}.`) ? m : []))
  return found.length ? found : undefined
}

// The legend of a field drawn by a widget of its own rather than FieldEditor.
function FieldLegendFor({ field }: { field: Field }) {
  return <FieldLegend label={labelOf(field.key)} optional={field.optional} description={field.description} />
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
  | { state: "run"; runs: RunSummary[]; run: RunSummary; ran: boolean }

// The selected node in the newest Run it ran in, or the Run picked, in the same Node panel as a Run's Logs; fetched afresh on selection or refresh.
function NodeRun({ flow, nodeId, label, type }: { flow: Flow; nodeId: string; label: string; type: string }) {
  const flowId = flow.id
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" })
  const [refresh, setRefresh] = useState(0)
  const [pickedRun, setPickedRun] = useState<string>()

  useEffect(() => {
    let live = true
    setLoaded({ state: "loading" })
    void (async (): Promise<Loaded> => {
      const runs = flowRuns((await api.runs({ flow: flowId, limit: RUNS_LISTED })).items, flowId)
      if (!runs.length) return { state: "none" }

      const read = async (id: string) => (await api.run(id)).events
      const picked = runs.find(r => r.id === pickedRun)
      const found = picked
        ? { run: picked, attempts: nodeAttempts(await read(picked.id), nodeId) }
        : await newestNodeRun(runs, nodeId, read)

      return { state: "run", runs, run: found?.run ?? runs[0]!, ran: Boolean(found?.attempts.length) }
    })()
      .catch((err: Error): Loaded => ({ state: "error", message: err.message }))
      .then(next => live && setLoaded(next))

    return () => { live = false }
  }, [flowId, nodeId, refresh, pickedRun])

  if (loaded.state === "loading") return <div className="flex justify-center py-12"><span className="loading loading-spinner loading-sm" /></div>
  if (loaded.state === "error") return <div role="alert" className="alert alert-error alert-soft text-sm">Could not load runs: {loaded.message}</div>
  if (loaded.state === "none") return <LastRun />

  const { runs, run, ran } = loaded
  const latest = runs[0]!

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-xs">
        <select className="select select-xs min-w-0 flex-1" aria-label="Run" value={run.id} onChange={e => setPickedRun(e.target.value)}>
          {runs.map((r, i) => (
            <option key={r.id} value={r.id}>{runLabel(r, i === 0)}</option>
          ))}
        </select>
        <button type="button" className="btn btn-ghost btn-xs" onClick={() => setRefresh(n => n + 1)}>Refresh</button>
      </div>
      <NodeRunLimits key={`${run.id}:${nodeId}`} runId={run.id} nodeId={nodeId} finished={!isActive(run)} />
      {overrunOf(run) && <p role="status" className="text-xs font-medium text-warning">{overrunOf(run)}</p>}
      {!pickedRun && run.id !== latest.id && (
        <p className="text-xs opacity-60">From an earlier Run: the latest Run (<code>{latest.id.slice(0, 8)}</code>, {latest.status}) has not reached this node.</p>
      )}
      {ran
        ? <NodePanel key={`${run.id}:${nodeId}`} version={refresh} runId={run.id} nodeId={nodeId} label={label} type={type} flow={flow} live={isActive(run)} />
        : <Empty title="Not in this Run">{pickedRun ? "This node did not run in this Run." : `This node did not run in the Flow's last ${runs.length} Runs.`}</Empty>}
    </div>
  )
}

function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 py-12 text-center">
      <span className="font-semibold">{title}</span>
      <span className="text-sm opacity-60">{children}</span>
    </div>
  )
}
