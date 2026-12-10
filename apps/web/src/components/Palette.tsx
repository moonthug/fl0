import { NODE_TYPES, type NodeType } from "@fl0/graph"
import { useCatalog } from "../lib/catalog.ts"
import { draftNode } from "../lib/draft.ts"
import { NodeIcon } from "../nodes/icons.tsx"
import { NodeShape } from "../nodes/NodeShape.tsx"

export const NODE_DRAG_TYPE = "application/x-fl0-node"

const blurb: Record<NodeType, string> = {
  trigger: "Starts a Run",
  agent: "Claude works a prompt",
  script: "Runs a command",
  gate: "A command that must pass",
  decision: "Picks the next Edge",
  store: "Reads or writes an Adapter",
  human: "Asks a person",
  subflow: "Runs another Flow",
}

// Drag a type onto the canvas, or click it to drop it in the middle of the view.
export function Palette({ onAdd }: { onAdd: (type: NodeType) => void }) {
  const catalog = useCatalog()

  return (
    <ul className="menu min-h-full w-60 gap-1 bg-base-200 p-3">
      <li className="menu-title">Nodes</li>
      {NODE_TYPES.map(type => (
        <li key={type}>
          <button
            type="button"
            draggable
            onDragStart={e => {
              e.dataTransfer.setData(NODE_DRAG_TYPE, type)
              e.dataTransfer.effectAllowed = "move"
            }}
            onClick={() => onAdd(type)}
            className="cursor-grab active:cursor-grabbing"
            aria-label={`Add ${type} node`}
          >
            <NodeShape type={type} width={30} height={20} stroke={1.5} className="shrink-0" />
            <span className="flex flex-col items-start">
              <span className="inline-flex items-center gap-1 font-semibold">
                <NodeIcon node={draftNode(type)} catalog={catalog} />
                {type}
              </span>
              <span className="text-xs opacity-60">{blurb[type]}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
