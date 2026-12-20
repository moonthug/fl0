import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { useCatalog } from "../lib/catalog.ts"
import { AdapterGlyph, ProviderGlyph, SourceGlyph } from "../nodes/icons.tsx"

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

type Choice = { value: string; text: string }

// A native select can't draw an icon in its options, so these get a listbox of their own.
function IconSelect({ id, value, options, none, invalid, onChange, glyph }: Props & { glyph(value: string): ReactNode }) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const listId = useId()

  const choices: Choice[] = [
    ...(none === undefined ? [] : [{ value: "", text: none }]),
    // A stored value the list no longer has stays visible, flagged, rather than silently changing.
    ...(value !== "" && !options.includes(value) ? [{ value, text: `${value} (not found)` }] : []),
    ...options.map(o => ({ value: o, text: o })),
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

  const show = () => {
    setActive(Math.max(0, choices.findIndex(c => c.value === value)))
    setOpen(true)
  }
  const pick = (choice: Choice) => {
    setOpen(false)
    if (choice.value !== value) onChange(choice.value)
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && open) return setOpen(false)
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter" && e.key !== " ") return
    e.preventDefault()
    if (!open) return show()
    if (e.key === "Enter" || e.key === " ") return pick(choices[active]!)

    setActive((active + (e.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length)
  }

  return (
    <div ref={box} className="relative">
      <button
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-invalid={invalid}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        className={`select select-sm w-full cursor-pointer items-center gap-2 text-left ${invalid ? "select-error" : ""}`}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
      >
        {value !== "" && glyph(value)}
        <span className={current ? "truncate" : "truncate opacity-50"}>{current?.text ?? "Choose…"}</span>
      </button>
      {open && (
        <ul id={listId} role="listbox" className="absolute z-20 mt-1 flex w-full flex-col rounded-field border border-base-300 bg-base-100 p-1 shadow-lg">
          {choices.map((c, i) => (
            <li
              key={c.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={c.value === value}
              data-value={c.value}
              className={`flex cursor-pointer items-center gap-2 rounded-field px-2 py-1 text-sm ${i === active ? "bg-base-300" : ""} ${c.value === value ? "font-semibold" : ""}`}
              onPointerEnter={() => setActive(i)}
              onClick={() => pick(c)}
            >
              {/* The empty choice keeps the icon's width, so the names line up. */}
              {c.value === "" ? <span className="w-4 shrink-0" /> : glyph(c.value)}
              <span className="truncate">{c.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
