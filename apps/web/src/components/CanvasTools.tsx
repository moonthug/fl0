import { Braces, Grid3x3, Redo2, Sparkles, Undo2, WandSparkles } from "lucide-react"
import type { ReactNode } from "react"

type ToolProps = { icon: ReactNode; label: string; title?: string; iconOnly?: boolean; pressed?: boolean; disabled?: boolean; onClick(): void }

// Every tool looks alike; one that is on takes the primary colour.
function Tool({ icon, label, title = label, iconOnly, pressed, disabled, onClick }: ToolProps) {
  return (
    <button
      type="button"
      className={`btn btn-ghost btn-sm font-normal ${iconOnly ? "btn-square" : "gap-1.5"} ${pressed ? "text-primary" : "text-base-content/70"}`}
      aria-label={iconOnly ? label : undefined}
      aria-pressed={pressed}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {icon}{!iconOnly && label}
    </button>
  )
}

const Divider = () => <span className="mx-1 h-5 w-px bg-base-300" aria-hidden />

type Props = {
  undo?: () => void
  redo?: () => void
  snap: boolean
  onSnap(): void
  tidy?: () => void
  tidying: boolean
  generating: boolean
  onGenerate(): void
  json: boolean
  onJson(): void
}

// What acts on the Editor's canvas, at the end of its tab row. undo, redo and tidy are left out when there is nothing for them to do.
export function CanvasTools({ undo, redo, snap, onSnap, tidy, tidying, generating, onGenerate, json, onJson }: Props) {
  return (
    <>
      <Tool icon={<Undo2 size={16} aria-hidden />} label="Undo" title="Undo (⌘Z)" iconOnly disabled={!undo} onClick={() => undo?.()} />
      <Tool icon={<Redo2 size={16} aria-hidden />} label="Redo" title="Redo (⇧⌘Z)" iconOnly disabled={!redo} onClick={() => redo?.()} />
      <Divider />
      <Tool icon={<Grid3x3 size={14} aria-hidden />} label="Snap" title="Snap nodes to a 16px grid (hold Alt to place freely)" pressed={snap} onClick={onSnap} />
      <Tool icon={tidying ? <span className="loading loading-spinner loading-xs" /> : <WandSparkles size={14} aria-hidden />} label="Tidy" title="Lay the Flow out left to right" disabled={!tidy} onClick={() => tidy?.()} />
      <Divider />
      <Tool icon={<Sparkles size={14} aria-hidden />} label="Generate" title="Generate a Flow" pressed={generating} onClick={onGenerate} />
      <Tool icon={<Braces size={14} aria-hidden />} label="JSON" title="The draft as JSON" pressed={json} onClick={onJson} />
    </>
  )
}
