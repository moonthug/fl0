import { Clock, Hand } from "lucide-react"
import type { Question } from "../lib/questions.ts"
import { timeLeft } from "../lib/questions.ts"

// What the dock knows of a question besides the question itself: its Node's label, its Run's Flow and subject, and the ticket key in that.
export type QuestionContext = { label: string; flow?: string; key?: string; subject?: string }

export function TimeLeft({ q, now }: { q: Question; now: number }) {
  const { label, urgent } = timeLeft(q, now)

  return <span className={urgent ? "badge badge-sm badge-error badge-soft shrink-0 gap-1" : "badge badge-sm badge-ghost shrink-0 gap-1"}><Clock size={10} aria-hidden />{label}</span>
}

// The label and "Flow · KEY", as the chip, the "+N more" list and the window's header show them.
export function QuestionTitle({ context }: { context: QuestionContext }) {
  return (
    <span className="flex min-w-0 flex-col text-left">
      <span className="truncate text-sm font-semibold">{context.label}</span>
      {/* The Flow's name gives way before the ticket key does. */}
      <span className="flex min-w-0 gap-1 text-xs opacity-70">
        {context.flow && <span className="truncate">{context.flow}</span>}
        {context.flow && context.key && <span aria-hidden>·</span>}
        {context.key && <span className="shrink-0">{context.key}</span>}
      </span>
    </span>
  )
}

type Props = { q: Question; id: string; context: QuestionContext; now: number; onOpen: () => void }

// A minimised question: one button in the dock's row.
export function QuestionChip({ q, id, context, now, onOpen }: Props) {
  const urgent = timeLeft(q, now).urgent

  return (
    <button
      type="button"
      data-chip={id}
      onClick={onOpen}
      className={urgent ? "flex w-64 cursor-pointer items-center gap-2 rounded-box border border-error/70 bg-base-100 px-3 py-2 shadow-lg hover:bg-base-200" : "flex w-64 cursor-pointer items-center gap-2 rounded-box border border-warning/60 bg-base-100 px-3 py-2 shadow-lg hover:bg-base-200"}
    >
      <Hand size={16} aria-hidden className="shrink-0 text-warning" />
      <span className="min-w-0 flex-1"><QuestionTitle context={context} /></span>
      <TimeLeft q={q} now={now} />
    </button>
  )
}

type MoreProps = { items: { q: Question; id: string; context: QuestionContext }[]; now: number; onOpen: (id: string) => void }

// Chips past the first few fold into one, whose list opens any of them.
export function MoreChip({ items, now, onOpen }: MoreProps) {
  return (
    <div className="dropdown dropdown-top dropdown-end" data-more>
      <button type="button" tabIndex={0} className="flex cursor-pointer items-center gap-2 rounded-box border border-warning/60 bg-base-100 px-3 py-3 text-sm font-semibold shadow-lg hover:bg-base-200">
        <Hand size={16} aria-hidden className="text-warning" />+{items.length} more
      </button>
      <ul tabIndex={0} className="dropdown-content menu z-30 mb-2 w-72 rounded-box border border-base-300 bg-base-100 p-1 shadow-xl">
        {items.map(({ q, id, context }) => (
          <li key={id}>
            <button type="button" data-row={id} onClick={() => onOpen(id)} className="flex items-center gap-2">
              <Hand size={14} aria-hidden className="shrink-0 text-warning" />
              <span className="min-w-0 flex-1"><QuestionTitle context={context} /></span>
              <TimeLeft q={q} now={now} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
