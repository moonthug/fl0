import { useState } from "react"
import { descriptionOf, exampleOf, labelOf, shapeOf, type Field } from "../lib/schemaForm.ts"
import { InfoTip } from "./InfoTip.tsx"

type Props = { id: string; raw: string; field: Field; error?: string; change(next: string): void }

const NUMBERS = ["maxAttempts", "intervalSec", "backoffRate", "maxDelaySec"] as const

// The stored retry, or undefined when it is off; FieldEditor holds it as JSON so its schema checks every edit.
export function parseRetry(raw: string): Record<string, unknown> | undefined {
  if (raw.trim() === "") return undefined
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

// A number box per setting and a tick box per failure kind; each edit goes back to FieldEditor as JSON.
export function RetryEditor({ id, raw, field, error, change }: Props) {
  // "1." reads as 1, so what is typed stays as typed until the box loses focus.
  const [typed, setTyped] = useState<Record<string, string>>({})
  const retry = parseRetry(raw)
  if (!retry) return null

  const shape = shapeOf(field.schema)
  const parsed = field.schema.safeParse(retry)
  // With its defaults filled in, so a box left empty shows what the engine will use.
  const filled = (parsed.success ? parsed.data : undefined) as Record<string, unknown> | undefined
  const write = (next: Record<string, unknown>) => change(JSON.stringify(next))
  const setNumber = (key: string, text: string) => {
    setTyped(t => ({ ...t, [key]: text }))
    const n = Number(text.trim())
    // Text that isn't a number still reaches the schema, so the box gets its message.
    write({ ...retry, [key]: text.trim() === "" ? undefined : Number.isNaN(n) ? text : n })
  }
  const on = (retry.on ?? filled?.on ?? []) as string[]
  const kinds = [...field.options, ...on.filter(k => !field.options.includes(k))]
  const tick = (kind: string, checked: boolean) => write({ ...retry, on: checked ? [...on, kind] : on.filter(k => k !== kind) })

  return (
    <div className="ml-1 flex flex-col gap-1 border-l border-base-300 pl-3" onBlur={() => setTyped({})}>
      {NUMBERS.map(key => {
        const boxId = key === "maxAttempts" ? id : `${id}-${key}`
        // The default the engine will use, or for a setting with none, the schema's example.
        const fallback = filled?.[key] ?? (shape[key] && exampleOf(shape[key]))

        return (
          <div key={key} className="flex items-center gap-2">
            <span className="flex min-w-0 flex-1 items-center gap-1 text-xs">
              <label htmlFor={boxId} className="truncate">{labelOf(key)}</label>
              <InfoTip label={labelOf(key)} text={shape[key] && descriptionOf(shape[key])} />
            </span>
            <input
              id={boxId}
              type="text"
              inputMode="decimal"
              className={`input input-sm w-24 font-mono ${error?.startsWith(`${key}:`) ? "input-error" : ""}`}
              value={typed[key] ?? (retry[key] === undefined ? "" : String(retry[key]))}
              placeholder={fallback === undefined ? undefined : String(fallback)}
              onChange={e => setNumber(key, e.target.value)}
            />
          </div>
        )
      })}
      <div className="flex items-center gap-1 pt-1 text-xs">
        <span>{labelOf("on")}</span>
        <InfoTip label={labelOf("on")} text={shape.on && descriptionOf(shape.on)} />
      </div>
      <ul className="flex flex-col gap-0.5" aria-label={labelOf("on")}>
        {kinds.map(kind => (
          <li key={kind}>
            <label className="flex cursor-pointer items-center gap-2 font-mono text-xs">
              <input type="checkbox" className="checkbox checkbox-xs checkbox-primary" checked={on.includes(kind)} onChange={e => tick(kind, e.target.checked)} />
              {kind}
              {!field.options.includes(kind) && <span className="badge badge-xs badge-warning">other</span>}
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}
