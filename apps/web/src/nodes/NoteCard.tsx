import { NodeResizeControl, ResizeControlVariant, useViewportStore, type ControlPosition, type NodeProps } from "@xyflow/react"
import { createContext, useContext, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react"
import { Bold, Code, Link, List, StickyNote } from "lucide-react"
import type { NOTE_COLORS } from "@fl0/graph"
import { Spans } from "../components/NodeLogView.tsx"
import { markdownBlocks, markdownMarks } from "../lib/markdown.ts"
import type { NoteNode } from "../lib/toFlow.ts"

// How the Editor takes a note's text; with none, as on a read-only canvas, a note can't be edited.
export type NoteColor = (typeof NOTE_COLORS)[number]

export type NoteEditing = { setText(id: string, text: string): void; endEdit(): void }
export const NoteEditingContext = createContext<NoteEditing | undefined>(undefined)

// Full class strings, so Tailwind sees them whole; the colour shows only in the fold, so the card tints no Node on it.
export const NOTE_FOLD: Record<NoteColor, string> = {
  yellow: "bg-[#f7e463]",
  blue: "bg-[#56a8f5]",
  green: "bg-[#7be0a6]",
  red: "bg-[#ff6b4e]",
  purple: "bg-[#b48cff]",
  grey: "bg-[#9a9aa6]",
}
export const NOTE_TEXT: Record<NoteColor, string> = {
  yellow: "text-[#f7e463]",
  blue: "text-[#56a8f5]",
  green: "text-[#7be0a6]",
  red: "text-[#ff6b4e]",
  purple: "text-[#b48cff]",
  grey: "text-[#9a9aa6]",
}

// Below this zoom the text can't be read, so the card shows as a silhouette with a chip, as a Node does.
export const NOTE_SILHOUETTE_ZOOM = 0.45

// The heading a silhouette names on hover: the first one, or else the first line.
export function noteTitle(text: string): string {
  const blocks = markdownBlocks(text)
  const block = blocks.find(b => b.kind === "heading") ?? blocks[0]
  if (!block) return ""
  if (block.kind === "code") return block.text.split("\n")[0]!
  const spans = block.kind === "list" ? block.items[0] ?? [] : block.spans

  return spans.map(s => s.text).join("")
}

export function NoteMarkdown({ text }: { text: string }) {
  return markdownBlocks(text).map((block, i) => {
    if (block.kind === "heading") return <h3 key={i} className="mb-1 text-base font-semibold"><Spans spans={block.spans} /></h3>
    if (block.kind === "para") return <p key={i} className="mb-1 whitespace-pre-wrap"><Spans spans={block.spans} /></p>
    if (block.kind === "code") return <pre key={i} className="mb-1 rounded bg-base-200 p-2 font-mono text-xs">{block.text}</pre>
    const items = block.items.map((item, j) => <li key={j}><Spans spans={item} /></li>)
    return block.ordered ? <ol key={i} className="mb-1 list-decimal pl-5">{items}</ol> : <ul key={i} className="mb-1 list-disc pl-5">{items}</ul>
  })
}

// Eight square handles, as the design shows: NodeResizer's edges are lines, which give no sign they can be dragged.
const RESIZE_AT: ControlPosition[] = ["top-left", "top", "top-right", "right", "bottom-right", "bottom", "bottom-left", "left"]

// A copy of the text behind the transparent textarea, its marks in the syntax colour, which is primary; built from React elements, never HTML.
function MarkedText({ text }: { text: string }) {
  return markdownMarks(text).map((part, i) => (part.mark ? <span key={i} className="text-[color:var(--color-syntax-keyword)]">{part.text}</span> : part.text))
}

// Each wraps the textarea's selection, or inserts its marks where the caret is.
const MARKS: { label: string; Icon: typeof Bold; wrap(s: string): string }[] = [
  { label: "Bold", Icon: Bold, wrap: s => `**${s || "bold"}**` },
  { label: "List", Icon: List, wrap: s => (s || "item").split("\n").map(l => `- ${l}`).join("\n") },
  { label: "Code", Icon: Code, wrap: s => `\`${s || "code"}\`` },
  { label: "Link", Icon: Link, wrap: s => `[${s || "text"}](https://)` },
]

// `zoom` overrides the canvas's, for tests.
export function NoteCard({ id, data, selected, zoom: given }: NodeProps<NoteNode> & { zoom?: number }) {
  const { note, readOnly } = data
  const editing = useContext(NoteEditingContext)
  const canEdit = Boolean(editing) && !readOnly
  const storeZoom = useViewportStore(s => s.transform[2])
  const zoom = given ?? storeZoom
  const [open, setOpen] = useState<"write" | "preview">()
  const area = useRef<HTMLTextAreaElement>(null)
  const marks = useRef<HTMLPreElement>(null)
  const pane = useRef<HTMLDivElement>(null)

  // The tab buttons don't take focus, so the pane shown takes it: Escape and clicking away still reach the card.
  useLayoutEffect(() => {
    if (open === "preview") pane.current?.focus()
    else if (open === "write") area.current?.focus()
  }, [open])
  const color = note.color ?? "yellow"
  const far = zoom < NOTE_SILHOUETTE_ZOOM && !open

  function close() {
    setOpen(undefined)
    editing?.endEdit()
  }

  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape") return
    e.stopPropagation()
    close()
  }

  // Checked after focus settles, as switching tabs removes the focused textarea before the new pane takes focus.
  function onBlur(e: FocusEvent<HTMLDivElement>) {
    if (!open) return
    const card = e.currentTarget
    setTimeout(() => { if (!card.contains(document.activeElement)) close() })
  }

  function mark(wrap: (s: string) => string) {
    const el = area.current
    if (!el) return
    const { selectionStart: from, selectionEnd: to, value } = el
    editing?.setText(note.id, value.slice(0, from) + wrap(value.slice(from, to)) + value.slice(to))
  }

  return (
    <>
      {canEdit && selected && RESIZE_AT.map(at => (
        <NodeResizeControl key={at} nodeId={id} position={at} variant={ResizeControlVariant.Handle} minWidth={160} minHeight={96} color="var(--select-ring)" className="!size-2 !rounded-none" />
      ))}
      <div
        data-note
        title={far ? noteTitle(note.text) : undefined}
        onDoubleClick={() => canEdit && setOpen("write")}
        onBlur={onBlur}
        className={`group relative h-full w-full overflow-hidden rounded-[8px] border bg-[#1c1c21] text-sm text-base-content ${selected ? "border-[color:var(--select-ring)] ring-2 ring-[color:var(--select-ring)]" : "border-[#2f2f36] hover:border-[#4a4a54]"}`}
      >
        {/* The dog-ear: the only place the note's colour shows. */}
        <span data-fold aria-hidden className={`absolute top-0 right-0 size-[22px] rounded-bl-[4px] transition-all [clip-path:polygon(0_0,100%_100%,0_100%)] group-hover:size-[28px] ${NOTE_FOLD[color]}`} />
        {far && (
          <span data-note-chip className="absolute top-3 left-3 grid size-16 place-items-center rounded-2xl bg-base-300">
            <StickyNote size={36} aria-hidden className={NOTE_TEXT[color]} />
          </span>
        )}
        {far && <span className="absolute top-20 left-3 hidden text-2xl font-semibold group-hover:block">{noteTitle(note.text)}</span>}
        {open && (
          // Escape from anywhere in the editor ends it, the tabs and mark buttons included.
          <div onKeyDown={onKey} className="nodrag nowheel flex h-full flex-col">
            <div className="flex flex-wrap items-center gap-1 border-b border-[#2f2f36] px-2 py-1">
              <div role="tablist" className="tabs tabs-xs tabs-box">
                {(["write", "preview"] as const).map(t => (
                  <button key={t} type="button" role="tab" aria-selected={open === t} className={open === t ? "tab tab-active" : "tab"} onMouseDown={e => e.preventDefault()} onClick={() => setOpen(t)}>{t === "write" ? "Write" : "Preview"}</button>
                ))}
              </div>
              {open === "write" && MARKS.map(({ label, Icon, wrap }) => (
                <button key={label} type="button" className="btn btn-ghost btn-xs btn-square" aria-label={label} title={label} onMouseDown={e => e.preventDefault()} onClick={() => mark(wrap)}><Icon size={12} aria-hidden /></button>
              ))}
            </div>
            {open === "write"
              ? (
                <div className="relative flex-1">
                  <pre ref={marks} data-marks aria-hidden className="pointer-events-none absolute inset-0 m-0 overflow-hidden p-3 font-mono text-xs break-words whitespace-pre-wrap"><MarkedText text={note.text} />{"\n"}</pre>
                  <textarea
                    ref={area}
                    autoFocus
                    value={note.text}
                    onChange={e => editing?.setText(note.id, e.target.value)}
                    onScroll={e => { if (marks.current) marks.current.scrollTop = e.currentTarget.scrollTop }}
                    spellCheck={false}
                    className="nodrag nowheel absolute inset-0 resize-none bg-transparent p-3 font-mono text-xs break-words whitespace-pre-wrap text-transparent caret-base-content outline-none"
                    aria-label="Note text"
                  />
                </div>
              )
              : <div ref={pane} tabIndex={-1} className="nowheel outline-none flex-1 overflow-auto p-3 pr-8"><NoteMarkdown text={note.text} /></div>}
          </div>
        )}
        {!open && !far && <div className="h-full overflow-hidden p-3 pr-8"><NoteMarkdown text={note.text} /></div>}
      </div>
    </>
  )
}
