import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { useCatalog } from "../lib/catalog.ts"
import { AdapterGlyph, ProviderGlyph, SourceGlyph } from "../nodes/icons.tsx"
import { NodeName, type NamedNode } from "./NodeName.tsx"

type Props = {
  id: string
  value: string
  options: string[]
  // The empty choice's name; left out, a value must be chosen.
  none?: string
  invalid?: boolean
  onChange(value: string): void
}

const SIZE = 16
const GAP = 4
const MAX_HEIGHT = 288
const WIDE_HEIGHT = 520

// A trigger's or store's adapter, each with its own icon from the catalog.
export function AdapterSelect(props: Props) {
  const catalog = useCatalog()

  return <IconSelect {...props} glyph={adapter => <AdapterGlyph adapter={adapter} catalog={catalog} size={SIZE} className="shrink-0" />} />
}

// What starts a trigger, with the icon its node is drawn with.
export function SourceSelect(props: Props) {
  return <IconSelect {...props} glyph={source => <SourceGlyph source={source} size={SIZE} className="shrink-0" />} />
}

// The LLM an agent node runs on, each with its icon.
export function ProviderSelect(props: Props) {
  return <IconSelect {...props} glyph={provider => <ProviderGlyph provider={provider} size={SIZE} className="shrink-0" />} />
}

type NodeSelectProps = Pick<Props, "id" | "value" | "onChange"> & {
  label: string
  nodes: (NamedNode & { id: string; note?: string })[]
}

// A Node of the Flow, each by its icon and name, with a note beside it where there is one.
export function NodeSelect({ nodes, ...props }: NodeSelectProps) {
  const show = (id: string) => {
    const { note, ...node } = nodes.find(n => n.id === id) ?? { label: id, note: undefined }

    return <><NodeName {...node} bare className="min-w-0" />{note && <span className="shrink-0 text-xs font-normal text-base-content/60">{note}</span>}</>
  }

  return <IconSelect {...props} options={nodes.map(n => n.id)} show={show} />
}

type Choice = { value: string; text: string }

// A native select can't draw an icon in its options, so these get a listbox of their own.
type IconSelectProps = Props & {
  // The control's name, where no <label> points at its id.
  label?: string
  glyph?(value: string): ReactNode
  // Draws the whole choice, in place of its icon and text.
  show?(value: string): ReactNode
  // Draws the choice made, where that differs from its row in the list.
  showPicked?(value: string): ReactNode
  // A choice's name, which typing its first letter jumps to; its value when left out.
  textOf?(value: string): string
  // Headings of groups, each by the value of the choice it goes above.
  headings?: ReadonlyMap<string, ReactNode>
  // What shows while no choice is made.
  placeholder?: string
  // Lets the list grow past the control, for long names.
  wide?: boolean
}

export function IconSelect({ id, label, value, options, none, invalid, onChange, glyph, show: draw, showPicked = draw, textOf = v => v, headings, placeholder = "Choose…", wide = false }: IconSelectProps) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const listId = useId()

  const choices: Choice[] = [
    ...(none === undefined ? [] : [{ value: "", text: none }]),
    // A stored value the list no longer has stays visible, flagged, rather than silently changing.
    ...(value !== "" && !options.includes(value) ? [{ value, text: `${value} (not found)` }] : []),
    ...options.map(o => ({ value: o, text: textOf(o) })),
  ]
  const current = choices.find(c => c.value === value)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("pointerdown", onDown)

    return () => document.removeEventListener("pointerdown", onDown)
  }, [open])

  // In the top layer, so neither a modal nor the inspector's scroll box can cut the list off.
  useLayoutEffect(() => {
    const el = list.current
    if (!open || !el) return
    const place = () => {
      const r = box.current!.getBoundingClientRect()
      const below = window.innerHeight - r.bottom - GAP * 2
      const above = r.top - GAP * 2
      const tallest = wide ? WIDE_HEIGHT : MAX_HEIGHT
      const up = below < Math.min(el.scrollHeight, tallest) && above > below
      const height = Math.min(tallest, up ? above : below)
      Object.assign(el.style, {
        left: `${r.left}px`, maxHeight: `${height}px`,
        ...(wide ? { width: "max-content", minWidth: `${r.width}px`, maxWidth: `min(28rem, ${window.innerWidth - r.left - GAP * 2}px)` } : { width: `${r.width}px` }),
        top: up ? "auto" : `${r.bottom + GAP}px`, bottom: up ? `${window.innerHeight - r.top + GAP}px` : "auto",
      })
    }
    // Absent where the browser, or jsdom, has no popovers: the list is still shown, fixed in place.
    el.showPopover?.()
    place()
    window.addEventListener("resize", place)
    window.addEventListener("scroll", place, true)

    return () => {
      window.removeEventListener("resize", place)
      window.removeEventListener("scroll", place, true)
    }
  }, [open, wide])

  const show = () => {
    setActive(Math.max(0, choices.findIndex(c => c.value === value)))
    setOpen(true)
  }
  const pick = (choice: Choice) => {
    setOpen(false)
    if (choice.value !== value) onChange(choice.value)
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && open) {
      // Closes the list alone, not the modal it is in.
      e.preventDefault()

      return setOpen(false)
    }
    if (/^[a-z0-9]$/i.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Kept from the page, whose own shortcuts are single letters too.
      e.stopPropagation()

      return open && jumpTo(e.key.toLowerCase())
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter" && e.key !== " ") return
    e.preventDefault()
    if (!open) return show()
    if (e.key === "Enter" || e.key === " ") return pick(choices[active]!)

    moveTo((active + (e.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length)
  }
  const moveTo = (next: number) => {
    setActive(next)
    list.current?.querySelectorAll("[role=option]")[next]?.scrollIntoView?.({ block: "nearest" })
  }
  // The next choice after this one that starts with the letter, going round.
  const jumpTo = (letter: string) => {
    const after = choices.map((_, i) => (active + 1 + i) % choices.length)
    const next = after.find(i => choices[i]!.text.toLowerCase().startsWith(letter))
    if (next !== undefined) moveTo(next)
  }

  return (
    <div ref={box} className="relative">
      <button
        id={id}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        data-value={value}
        aria-expanded={open}
        aria-controls={listId}
        aria-invalid={invalid}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        className={`select select-sm w-full cursor-pointer items-center gap-2 text-left ${invalid ? "select-error" : ""}`}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
      >
        {showPicked && current ? showPicked(value) : (
          <>
            {value !== "" && glyph?.(value)}
            <span className={current ? "truncate" : "truncate opacity-50"}>{current?.text ?? placeholder}</span>
          </>
        )}
      </button>
      {open && (
        <ul ref={list} id={listId} role="listbox" popover="manual" className="fixed inset-auto z-20 m-0 flex flex-col overflow-y-auto rounded-field text-base-content border border-base-300 bg-base-100 p-1 shadow-lg">
          {choices.map((c, i) => (
            <Fragment key={c.value}>
              {headings?.has(c.value) && <li role="presentation" data-heading className="flex items-center gap-2 px-2 pt-2 pb-1 text-xs font-semibold text-base-content/60">{headings.get(c.value)}</li>}
              <li
                id={`${listId}-${i}`}
                role="option"
                aria-selected={c.value === value}
                data-value={c.value}
                className={`flex cursor-pointer items-center gap-2 rounded-field py-1 pr-2 text-sm ${headings ? "pl-8" : "pl-2"} ${i === active ? "bg-base-300" : ""} ${c.value === value ? "font-semibold" : ""}`}
                onPointerEnter={() => setActive(i)}
                onClick={() => pick(c)}
              >
                {/* The empty choice keeps the icon's width, so the names line up. */}
                {draw ? draw(c.value) : <>{c.value === "" ? <span className="w-4 shrink-0" /> : glyph?.(c.value)}<span className="truncate">{c.text}</span></>}
              </li>
            </Fragment>
          ))}
        </ul>
      )}
    </div>
  )
}
