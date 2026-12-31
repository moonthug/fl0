import { Workflow } from "lucide-react"
import type { ReactNode } from "react"
import type { FlowSummary } from "../lib/api.ts"
import { IconSelect } from "./IconSelect.tsx"
import { FlowIcon } from "./Logo.tsx"

type Props = {
  flows: FlowSummary[]
  value?: string
  // The open Flow's name, for one not saved yet, which the list doesn't have.
  unsaved: string
  onChange(id: string): void
}

const isSubflow = (flow?: FlowSummary) => flow?.kind === "subflow"

function KindIcon({ subflow }: { subflow: boolean }) {
  return (
    <span data-kind={subflow ? "subflow" : "flow"} className="shrink-0">
      {subflow ? <Workflow size={16} className="text-node-subflow" aria-hidden /> : <FlowIcon size={16} />}
    </span>
  )
}

// The editor's Flow picker: Flows, then the Subflows they run, each with its saved version.
export function FlowSelect({ flows, value, unsaved, onChange }: Props) {
  const groups = [
    { name: "Flows", subflow: false, flows: flows.filter(f => !isSubflow(f)) },
    { name: "Subflows", subflow: true, flows: flows.filter(isSubflow) },
  ].filter(g => g.flows.length)
  const byId = new Map(flows.map(f => [f.id, f]))
  const nameOf = (id: string) => byId.get(id)?.name ?? id

  // Each group's heading goes above its first Flow.
  const headings = new Map<string, ReactNode>(groups.map(g => [g.flows[0]!.id, (
    <><KindIcon subflow={g.subflow} />{g.name}<span className="ml-auto font-normal tabular-nums">{g.flows.length}</span></>
  )]))

  const option = (id: string) => (
    <>
      <span className="min-w-0 flex-1 truncate" title={nameOf(id)}>{nameOf(id)}</span>
      {byId.get(id)?.version !== undefined && <span data-version className="badge badge-xs badge-soft shrink-0 font-mono font-normal">v{byId.get(id)!.version}</span>}
    </>
  )

  return (
    <IconSelect
      id="flow-picker"
      label="Flow"
      value={value ?? ""}
      options={groups.flatMap(g => g.flows.map(f => f.id))}
      textOf={nameOf}
      headings={headings}
      placeholder={unsaved}
      wide
      show={option}
      showPicked={id => <><KindIcon subflow={isSubflow(byId.get(id))} /><span className="truncate">{nameOf(id)}</span></>}
      onChange={onChange}
    />
  )
}
