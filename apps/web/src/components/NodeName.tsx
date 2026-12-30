import type { Flow, FlowNode } from "@fl0/graph"
import { useCatalog } from "../lib/catalog.ts"
import { NodeChip } from "../nodes/icons.tsx"
import { TypeChip } from "./TypeChip.tsx"

// A Node as text names it: its label and type, and the Node itself where the Flow is at hand, for its own icon.
export type NamedNode = { label: string; type?: string; node?: FlowNode }
export type NodeOf = (id: string) => NamedNode | undefined

export const nodeIn = (flow: Flow | undefined): NodeOf => id => {
  const node = flow?.nodes.find(n => n.id === id)

  return node && { label: node.label || node.id, type: node.type, node }
}

// The Node's own icon on its type's colour, or the type's when the Node isn't at hand; relative, to sit over a stack's line.
export function NodeMark({ type, node, size = 16 }: Omit<NamedNode, "label"> & { size?: 16 | 20 }) {
  const catalog = useCatalog()
  if (node) return <NodeChip node={node} catalog={catalog} size={size} icon={size === 20 ? 13 : 11} radius={4} className="relative shrink-0" />

  return type ? <span className="relative shrink-0"><TypeChip type={type} size={size === 20 ? "sm" : "xs"} /></span> : null
}

// A Node's name set apart from the words around it: its icon in its type's colour, then its label. Bare, it is plain text beside the icon, for a list.
export function NodeName({ label, type, node, bare = false, className = "" }: NamedNode & { bare?: boolean; className?: string }) {
  return (
    <span data-node-name className={`inline-flex max-w-full items-center align-middle font-sans leading-5 text-base-content no-underline ${bare ? "gap-2 font-normal" : "gap-1 font-medium rounded bg-base-300 py-px pr-1.5 pl-0.5 text-[0.92em]"} ${className}`}>
      <NodeMark type={type} node={node} />
      <span className="truncate">{label}</span>
    </span>
  )
}

// fl0's reasons and issues open with the Node's id, as in "build: run budget spent"; it is shown as the Node's name.
const OPENS_WITH_ID = /^([a-z][\w-]*)(?=: | has nowhere to go| reached its limit)/

export function NodeText({ text, nodeOf }: { text: string; nodeOf?: NodeOf }) {
  const id = OPENS_WITH_ID.exec(text)?.[1]
  const named = id && nodeOf?.(id)
  if (!named) return text

  return <><NodeName {...named} />{text.slice(id.length)}</>
}
