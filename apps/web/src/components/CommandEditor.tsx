import { useLayoutEffect, useRef, type ReactNode } from "react"
import { ChevronDown, ChevronUp, ScrollText, SquareTerminal, X } from "lucide-react"
import { commandSuggest, shellRoles, type ShellRoles } from "../lib/commandSuggest.ts"
import type { TemplateContext } from "../lib/templateSuggest.ts"
import { TemplateEditor } from "./TemplateEditor.tsx"

type Props = {
  id: string
  // The command's argv: the program, then one item per argument.
  items: string[]
  error?: string
  // The node the command belongs to, for {{…}} suggestions; without it the arguments are plain text.
  context?: TemplateContext
  change(next: string[]): void
}

// `dollar`: the script reads this argument as a $n, shown in the colour of a template value.
type Role = { name: string; mark: ReactNode; title: string; hint: string; dollar?: boolean }

// What argument `i` is for: the program, an `sh -c` script, one of the script's $n, or a plain argument.
function roleOf(i: number, roles: ShellRoles | undefined): Role {
  if (i === 0) return { name: "Program", mark: <SquareTerminal size={14} aria-hidden />, title: "The program to run", hint: "program, such as sh" }
  if (i === roles?.script) return { name: "Script", mark: <ScrollText size={14} aria-hidden />, title: "The script -c runs; later arguments are its $0, $1…", hint: "script; $1… reads the arguments below" }
  const n = roles?.positional(i)
  if (n === 0) return { name: `Argument ${i} ($0)`, mark: "$0", title: "$0: the script's name in its error messages", hint: "name", dollar: true }
  if (n !== undefined) return { name: `Argument ${i} ($${n})`, mark: `$${n}`, title: `$${n} in the script`, hint: "argument", dollar: true }

  return { name: `Argument ${i}`, mark: String(i), title: `Argument ${i}`, hint: "argument" }
}

// A script or gate node's command, one box per argument: the engine runs it without a shell, so template values stay separate arguments.
export function CommandEditor({ id, items, error, context, change }: Props) {
  const roles = shellRoles(items)
  const set = (i: number, v: string) => change(items.map((item, j) => (j === i ? v : item)))
  const move = (i: number, by: number) => {
    const next = [...items]
    next.splice(i + by, 0, ...next.splice(i, 1))
    change(next)
  }

  return (
    <div className="flex flex-col gap-1">
      {items.map((item, i) => {
        const role = roleOf(i, roles)
        const boxId = i === 0 ? id : `${id}-${i}`

        return (
          <div key={i} className="group flex items-start gap-1">
            <span
              className={`flex h-[1.875rem] w-7 shrink-0 items-center justify-center font-mono text-[0.625rem] ${role.dollar ? "text-secondary" : "opacity-50"}`}
              title={role.title}
            >
              {role.mark}
            </span>
            <div className="min-w-0 flex-1">
              {context
                ? <TemplateEditor id={boxId} label={role.name} value={item} context={context} invalid={!!error} size="grow" hint={role.hint} complete={(before, explicit) => commandSuggest(items, i, before, explicit)} onChange={v => set(i, v)} />
                : <GrowingTextarea id={boxId} label={role.name} value={item} invalid={!!error} hint={role.hint} onChange={v => set(i, v)} />}
            </div>
            <div className="flex h-[1.875rem] shrink-0 items-center opacity-40 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
              <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label={`Move ${role.name} up`} disabled={i === 0} onClick={() => move(i, -1)}><ChevronUp size={14} /></button>
              <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label={`Move ${role.name} down`} disabled={i === items.length - 1} onClick={() => move(i, 1)}><ChevronDown size={14} /></button>
              <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label={`Remove ${role.name}`} onClick={() => change(items.filter((_, j) => j !== i))}><X size={14} /></button>
            </div>
          </div>
        )
      })}
      <button type="button" className="btn btn-ghost btn-xs self-start" onClick={() => change([...items, ""])}>+ Argument</button>
    </div>
  )
}

type TextareaProps = { id: string; label: string; value: string; invalid: boolean; hint: string; onChange(v: string): void }

// One line high, taller with each line typed, up to 16rem.
function GrowingTextarea({ id, label, value, invalid, hint, onChange }: TextareaProps) {
  const box = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const el = box.current!
    el.style.height = "auto"
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
  }, [value])

  return (
    <textarea
      ref={box}
      id={id}
      rows={1}
      className={`textarea max-h-64 min-h-0 w-full resize-none px-2 py-[0.3125rem] font-mono text-xs leading-normal ${invalid ? "textarea-error" : ""}`}
      value={value}
      placeholder={hint}
      aria-label={label}
      aria-invalid={invalid}
      spellCheck={false}
      onChange={e => onChange(e.target.value)}
    />
  )
}
