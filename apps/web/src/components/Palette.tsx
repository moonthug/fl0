import { NODE_TYPES, type NodeType } from "@fl0/graph"
import { PanelLeftClose, PanelLeftOpen } from "lucide-react"
import { useState } from "react"
import { useCatalog } from "../lib/catalog.ts"
import { draftNode, typeOf, type PaletteKind } from "../lib/draft.ts"
import { loadPaletteOpen, savePaletteOpen } from "../lib/paletteOpen.ts"
import { NodeChip } from "../nodes/icons.tsx"
import { NodeShape } from "../nodes/NodeShape.tsx"
import { shapeOf, type ShapeKind } from "../nodes/shapes.ts"

export const NODE_DRAG_TYPE = "application/x-fl0-node"

// One size for every type keeps the rows level; at 62×42 a 20px chip clears even the terminator's outline.
export const SHAPE = { width: 62, height: 42 }
export const CHIP = { size: 20, radius: 5.5, icon: 13 }
// A decision's diamond is only as wide as it is tall, so its chip is smaller.
export const chipOf = (kind: ShapeKind) => (kind === "decision" ? { size: 18, radius: 5, icon: 12 } : CHIP)
export const STROKE = 1.3
// An End's line is twice as heavy, as on the canvas, and the corners are the canvas's at this size.
export const strokeOf = (type: NodeType) => (type === "end" ? 2 * STROKE : STROKE)
export const MINI_CORNER: Partial<Record<NodeType, number>> = { agent: 10, script: 2, subflow: 4 }

// Where the chip sits in the shape: centred, but a cylinder's drops 3px to clear the lid's near rim.
export function chipBox(kind: ShapeKind): { left: number; top: number } {
  const drop = kind === "cylinder" ? 3 : 0
  const { size } = chipOf(kind)

  return { left: (SHAPE.width - size) / 2, top: (SHAPE.height - size) / 2 + drop }
}

// A switch sits beside the decision it is a kind of.
export const PALETTE: PaletteKind[] = NODE_TYPES.flatMap((type): PaletteKind[] => (type === "decision" ? [type, "switch"] : [type]))

const blurb: Record<PaletteKind, string> = {
  trigger: "Starts a Run",
  agent: "Claude works a prompt",
  script: "Runs a command",
  gate: "A command that must pass",
  decision: "Leaves on yes or no",
  switch: "Takes the first case that holds",
  store: "Reads or writes an Adapter",
  human: "Asks a person",
  subflow: "Runs another Flow",
  end: "Closes a branch with an outcome",
}

// Drag a type onto the canvas, or click it to drop it in the middle of the view. Shrunk, it is the icons alone, which work the same.
export function Palette({ onAdd }: { onAdd: (kind: PaletteKind) => void }) {
  const catalog = useCatalog()
  const [open, setOpen] = useState(loadPaletteOpen)
  const Icon = open ? PanelLeftClose : PanelLeftOpen
  const label = open ? "Shrink palette" : "Expand palette"

  function toggle() {
    setOpen(!open)
    savePaletteOpen(!open)
  }

  return (
    <ul className={`menu min-h-full gap-1 bg-base-200 ${open ? "w-68 p-3" : "w-22 p-2"}`}>
      <li className={`menu-title flex-row items-center px-1 ${open ? "justify-between pl-3" : "justify-center"}`}>
        {open && "Nodes"}
        <button type="button" className="btn btn-ghost btn-sm btn-square" onClick={toggle} aria-expanded={open} aria-label={label} title={label}>
          <Icon size={16} aria-hidden />
        </button>
      </li>
      {PALETTE.map(kind => (
        <li key={kind}>
          <button
            type="button"
            draggable
            onDragStart={e => {
              e.dataTransfer.setData(NODE_DRAG_TYPE, kind)
              e.dataTransfer.effectAllowed = "move"
            }}
            onClick={() => onAdd(kind)}
            className={`cursor-grab active:cursor-grabbing ${open ? "" : "justify-center px-1"}`}
            title={open ? undefined : `${kind}: ${blurb[kind]}`}
            aria-label={`Add ${kind} node`}
          >
            <span className="relative shrink-0" style={SHAPE} data-testid="palette-shape">
              <NodeShape type={typeOf(kind)} kind={shapeOf(draftNode(kind))} width={SHAPE.width} height={SHAPE.height} stroke={strokeOf(typeOf(kind))} radius={MINI_CORNER[typeOf(kind)]} className="absolute inset-0" />
              <NodeChip node={draftNode(kind)} catalog={catalog} {...chipOf(shapeOf(draftNode(kind)))} className="absolute" style={chipBox(shapeOf(draftNode(kind)))} />
            </span>
            {open && (
              <span className="flex flex-col items-start">
                <span className="font-semibold">{kind}</span>
                <span className="text-xs opacity-60">{blurb[kind]}</span>
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  )
}
