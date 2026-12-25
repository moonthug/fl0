import type { ReactNode } from "react"
import type { Attempt, InputField } from "../../lib/attempts.ts"

const show = (value: unknown) => (Array.isArray(value) ? value.join(", ") : typeof value === "object" && value !== null ? JSON.stringify(value) : String(value))

// What the attempt was given: its settings, then each field as it ran, filled-in values tinted.
export function InputPart({ attempt }: { attempt: Attempt }) {
  const input = attempt.input
  if (!input) return <p className="p-4 text-sm opacity-60">input not recorded: this Run is older than fl0 recording what each attempt was given.</p>
  const settings = Object.entries(input.settings ?? {})

  return (
    <div className="flex flex-col gap-3 p-3">
      {(settings.length > 0 || input.env?.length) && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          {settings.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="opacity-60">{k}</dt>
              <dd className="font-mono">{show(v)}</dd>
            </div>
          ))}
          {input.env?.length
            ? (
              <div className="contents">
                <dt className="opacity-60">env</dt>
                <dd className="flex flex-wrap gap-1">
                  {input.env.map(name => <span key={name} className="badge badge-sm badge-ghost font-mono" title="value masked">{name} ••••</span>)}
                </dd>
              </div>
            )
            : null}
        </dl>
      )}
      {Object.entries(input.fields).map(([name, field]) => (
        <div key={name}>
          <p className="mb-1 text-xs opacity-60">{name} · {field.value.split("\n").length} lines</p>
          <pre className="max-h-96 overflow-auto rounded-box bg-base-200 p-2 font-mono text-xs whitespace-pre-wrap">{tinted(field)}</pre>
        </div>
      ))}
    </div>
  )
}

// The filled-in value with each {{ref}}'s value marked, named by its template.
function tinted(field: InputField): ReactNode[] {
  const spans: { from: number; to: number; ref: string }[] = []
  for (const { ref, value } of field.refs) {
    if (!value || value === "****") continue
    for (let i = field.value.indexOf(value); i >= 0; i = field.value.indexOf(value, i + value.length)) spans.push({ from: i, to: i + value.length, ref })
  }
  spans.sort((a, b) => a.from - b.from || b.to - a.to)
  const out: ReactNode[] = []
  let at = 0
  for (const s of spans) {
    if (s.from < at) continue
    out.push(field.value.slice(at, s.from))
    out.push(<mark key={s.from} title={`{{${s.ref}}}`} className="rounded-sm bg-info/15 text-info">{field.value.slice(s.from, s.to)}</mark>)
    at = s.to
  }
  out.push(field.value.slice(at))

  return out
}
