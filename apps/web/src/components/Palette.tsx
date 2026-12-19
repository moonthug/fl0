import { NODE_TYPES, type NodeType } from "@fl0/graph"
import { useCatalog } from "../lib/catalog.ts"
import { draftNode } from "../lib/draft.ts"
import { NodeChip } from "../nodes/icons.tsx"
import { NodeShape } from "../nodes/NodeShape.tsx"
import { SHAPES, type ShapeKind } from "../nodes/shapes.ts"

export const NODE_DRAG_TYPE = "application/x-fl0-node"

// One size for every type keeps the rows level; at 62×42 a 20px chip clears even the diamond's and terminator's outlines.
export const SHAPE = { width: 62, height: 42 }
export const CHIP = { size: 20, radius: 5.5, icon: 13 }
export const STROKE = 1.3
// An End's line is twice as heavy, as on the canvas, and the corners are the canvas's at this size.
export const strokeOf = (type: NodeType) => (type === "end" ? 2 * STROKE : STROKE)
export const MINI_CORNER: Partial<Record<NodeType, number>> = { agent: 10, script: 2, subflow: 4 }

// Where the chip sits in the shape: centred, but a cylinder's drops 3px to clear the lid's near rim.
export function chipBox(kind: ShapeKind): { left: number; top: number } {
  const drop = kind === "cylinder" ? 3 : 0
  return { left: (SHAPE.width - CHIP.size) / 2, top: (SHAPE.height - CHIP.size) / 2 + drop }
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
  end: "Closes a branch with an outcome",
}

// Drag a type onto the canvas, or click it to drop it in the middle of the view.
export function Palette({ onAdd }: { onAdd: (type: NodeType) => void }) {
  const catalog = useCatalog()

  return (
    <ul className="menu min-h-full w-68 gap-1 bg-base-200 p-3">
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
            <span className="relative shrink-0" style={SHAPE} data-testid="palette-shape">
              <NodeShape type={type} width={SHAPE.width} height={SHAPE.height} stroke={strokeOf(type)} radius={MINI_CORNER[type]} className="absolute inset-0" />
              <NodeChip node={draftNode(type)} catalog={catalog} {...CHIP} className="absolute" style={chipBox(SHAPES[type].kind)} />
            </span>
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
