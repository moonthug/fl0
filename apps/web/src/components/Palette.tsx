import { NODE_TYPES, type NodeType } from "@fl0/graph"

export const NODE_DRAG_TYPE = "application/x-fl0-node"

// Full class names, so Tailwind can see them.
const swatch: Record<NodeType, string> = {
  trigger: "border-node-trigger bg-node-trigger/10 rounded-full",
  agent: "border-node-agent bg-node-agent/15",
  script: "border-node-script bg-node-script/15 rounded-sm",
  gate: "border-node-gate bg-node-gate/15",
  decision: "border-node-decision bg-node-decision/15",
  store: "border-node-store bg-node-store/15",
  human: "border-node-human bg-node-human/15 border-dashed rounded-full",
  subflow: "border-node-subflow bg-node-subflow/10 border-dashed",
}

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
            <span className={`size-5 shrink-0 border-2 ${swatch[type]}`} />
            <span className="flex flex-col items-start">
              <span className="font-semibold">{type}</span>
              <span className="text-xs opacity-60">{blurb[type]}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
