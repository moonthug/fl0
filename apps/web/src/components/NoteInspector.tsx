import { NOTE_COLORS, type Flow, type FlowNote } from "@fl0/graph"
import { estimatedSize } from "../lib/layout.ts"
import { NOTE_FOLD, type NoteColor } from "../nodes/NoteCard.tsx"
import { rise } from "../nodes/shapes.ts"
import { TYPE_FILL } from "../nodes/typeFill.ts"
import { ClosePanelButton } from "./ClosePanelButton.tsx"

const NAMES: Record<NoteColor, string> = { yellow: "Yellow", blue: "Blue", green: "Green", red: "Red", purple: "Purple", grey: "Grey" }

// The Nodes whose drawn box lies wholly inside the note.
export function framed(flow: Flow, note: FlowNote) {
  return flow.nodes.filter(n => {
    const { width, height } = estimatedSize(n)
    const top = n.y - rise(n)

    return n.x >= note.x && top >= note.y && n.x + width <= note.x + note.width && top + height <= note.y + note.height
  })
}

// A selected note: its colour, the Nodes it frames and its size. Its text is edited on the card.
export function NoteInspector({ flow, note, update, onClose }: { flow: Flow; note: FlowNote; update(id: string, patch: Partial<FlowNote>): void; onClose(): void }) {
  const color = note.color ?? "yellow"
  const frames = framed(flow, note)

  return (
    <aside className="flex w-[28rem] shrink-0 flex-col gap-4 border-l border-base-300 bg-base-200 p-4" aria-label="Inspector">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold">Note</h2>
        <ClosePanelButton onClose={onClose} />
      </div>
      <section>
        <h3 className="mb-2 text-sm font-semibold opacity-70">Colour</h3>
        <div className="grid grid-cols-3 gap-2">
          {NOTE_COLORS.map(c => (
            <button
              key={c}
              type="button"
              data-chip
              aria-label={NAMES[c]}
              aria-pressed={c === color}
              onClick={() => update(note.id, { color: c })}
              className={`btn btn-sm justify-start gap-2 ${c === color ? "outline-2 outline-[color:var(--select-ring)]" : ""}`}
            >
              <span aria-hidden className={`size-3 rounded-sm ${NOTE_FOLD[c]}`} />{NAMES[c]}
            </button>
          ))}
        </div>
      </section>
      <section>
        <h3 className="mb-2 text-sm font-semibold opacity-70">Frames</h3>
        <ul data-frames className="flex flex-col gap-1 text-sm">
          {frames.map(n => <li key={n.id} className="flex items-center gap-2"><span aria-hidden className={`size-3 rounded-sm ${TYPE_FILL[n.type]}`} />{n.label || n.id}</li>)}
          {!frames.length && <li className="opacity-60">No Nodes inside it</li>}
        </ul>
      </section>
      <section>
        <h3 className="mb-1 text-sm font-semibold opacity-70">Size</h3>
        <p className="text-sm tabular-nums">{Math.round(note.width)} × {Math.round(note.height)}</p>
      </section>
    </aside>
  )
}
