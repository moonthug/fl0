import { useState, type ReactNode } from "react"
import { templateSpans } from "@fl0/graph"
import { diffSummary, lineDiff, refSource, type Attempt, type DiffLine, type InputField } from "../../lib/attempts.ts"
import { NodeName, type NodeOf } from "../NodeName.tsx"

const show = (value: unknown) => (Array.isArray(value) ? value.join(", ") : typeof value === "object" && value !== null ? JSON.stringify(value) : String(value))

type Trace = {
  // Opens a Node's row at its Output.
  onTrace?(nodeId: string): void
  // Whether the Node has a row to open, so a ref to one the Run lacks isn't offered.
  canTrace?(nodeId: string): boolean
  nodeOf?: NodeOf
  // The Run's trigger payload, so a trigger.* value links to the ticket or PR beside it.
  trigger?: unknown
}
type Props = Trace & {
  attempt: Attempt
  // The attempt before this one, to diff against.
  previous?: Attempt
}

// What the attempt was given: its settings, then each field as it ran, filled-in values tinted and traced to their source.
export function InputPart({ attempt, previous, ...trace }: Props) {
  const [diffing, setDiffing] = useState(false)
  const input = attempt.input
  if (!input) return <p className="p-4 text-sm opacity-60">input not recorded</p>
  const settings = Object.entries(input.settings ?? {})
  const before = previous?.input

  return (
    <div className="flex flex-col gap-3 p-3">
      {before && (
        <div className="flex">
          <button type="button" aria-pressed={diffing} className={diffing ? "btn btn-xs btn-active" : "btn btn-xs btn-ghost"} onClick={() => setDiffing(d => !d)}>
            {`Δ vs attempt ${previous.attempt}`}
          </button>
        </div>
      )}
      {(settings.length > 0 || !!input.env?.length || !!input.inherited) && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          {settings.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="opacity-60">{k}</dt>
              <dd className="font-mono">{show(v)}</dd>
            </div>
          ))}
          {input.env?.length || input.inherited
            ? (
              <div className="contents">
                <dt className="opacity-60">env</dt>
                <dd className="flex flex-wrap gap-1">
                  {input.env?.map(name => <span key={name} className="badge badge-sm badge-ghost font-mono" title="value masked">{name} ••••</span>)}
                  {/* An older attempt recorded every name in env and has no count. */}
                  {input.inherited
                    ? <span className="badge badge-sm badge-ghost opacity-60 font-mono" title="names from the server's environment, not recorded">+{input.inherited} inherited</span>
                    : null}
                </dd>
              </div>
            )
            : null}
        </dl>
      )}
      {Object.entries(input.fields).map(([name, field]) => {
        const lines = `${name} · ${field.value.split("\n").length} lines`
        if (diffing && before) {
          const diff = lineDiff(before.fields[name]?.value ?? "", field.value)

          return (
            <div key={name}>
              <p className="mb-1 text-xs opacity-60">{lines} · {changeText(diff, previous!.attempt)}</p>
              <pre className="max-h-96 overflow-auto rounded-box bg-base-200 p-2 font-mono text-xs whitespace-pre-wrap">
                {diff.map((l, i) => <div key={i} data-diff={l.kind} className={DIFF[l.kind]}>{`${SIGN[l.kind]} ${l.text}`}</div>)}
              </pre>
            </div>
          )
        }

        return (
          <div key={name}>
            <p className="mb-1 text-xs opacity-60">{lines}</p>
            <pre className="max-h-96 overflow-auto rounded-box bg-base-200 p-2 font-mono text-xs whitespace-pre-wrap">{tinted(field, trace)}</pre>
            <Sources field={field} trace={trace} />
          </div>
        )
      })}
    </div>
  )
}

const DIFF: Record<DiffLine["kind"], string> = { same: "", added: "bg-success/15", removed: "bg-error/15 line-through" }
const SIGN: Record<DiffLine["kind"], string> = { same: " ", added: "+", removed: "−" }

// "2 lines added, 1 changed since attempt 2", leaving out the parts that are none.
function changeText(diff: DiffLine[], attempt: number): string {
  const sum = diffSummary(diff)
  const kinds = (["added", "removed", "changed"] as const).filter(k => sum[k] > 0)
  if (!kinds.length) return `no change since attempt ${attempt}`
  const parts = kinds.map((k, i) => (i === 0 ? `${sum[k]} ${sum[k] === 1 ? "line" : "lines"} ${k}` : `${sum[k]} ${k}`))

  return `${parts.join(", ")} since attempt ${attempt}`
}

// Each distinct ref in the field and where it points, clickable as its value is.
function Sources({ field, trace }: { field: InputField; trace: Trace }) {
  const refs = [...new Map(field.refs.map(r => [r.ref, r])).values()]
  if (!refs.length) return null

  return (
    <ul aria-label="sources" className="mt-1 flex flex-col gap-0.5 text-xs">
      <li className="opacity-60">sources</li>
      {refs.map(r => {
        const source = refSource(r.ref, r.value, field.refs, trace.trigger)
        const name = <span className="font-mono text-info">{`{{${r.ref}}}`}</span>
        if (source.kind === "node") {
          return (
            <li key={r.ref}>
              <button type="button" className="link link-hover inline-flex gap-2" disabled={!traceable(trace, source.nodeId)} onClick={() => trace.onTrace?.(source.nodeId)}>{name} <span>→ <NodeName {...(trace.nodeOf?.(source.nodeId) ?? { label: source.nodeId })} /> · Output</span></button>
            </li>
          )
        }
        if (source.kind === "trigger" && source.href) {
          return (
            <li key={r.ref} className="flex gap-2">{name} <a href={source.href} target="_blank" rel="noreferrer" className="link">→ {source.href}</a></li>
          )
        }

        return <li key={r.ref} className="flex gap-2">{name} <span className="opacity-60">→ {r.ref}</span></li>
      })}
    </ul>
  )
}

const traceable = (trace: Trace, nodeId: string) => !!trace.onTrace && (trace.canTrace?.(nodeId) ?? true)

// The filled-in value with each {{ref}}'s value marked, named by its template.
function tinted(field: InputField, trace: Trace = {}): ReactNode[] {
  const mark = (at: number, ref: string, text: string) => <Traced key={at} name={ref} text={text} field={field} trace={trace} />

  return byTemplate(field, mark) ?? bySearch(field, mark)
}

type Mark = (at: number, ref: string, text: string) => ReactNode

// A filled-in value, named by its template ref: a Node's opens that Node's Output, a trigger's links to its ticket or PR.
function Traced({ name: ref, text, field, trace }: { name: string; text: string; field: InputField; trace: Trace }) {
  const title = `{{${ref}}}`
  const source = refSource(ref, field.refs.find(r => r.ref === ref)?.value ?? text, field.refs, trace.trigger)
  if (source.kind === "node" && traceable(trace, source.nodeId)) {
    return <button type="button" title={title} className="inline cursor-pointer rounded-sm bg-info/15 text-left text-info underline decoration-dotted" onClick={() => trace.onTrace?.(source.nodeId)}>{text}</button>
  }
  if (source.kind === "trigger" && source.href) {
    return <a href={source.href} target="_blank" rel="noreferrer" title={title} className="rounded-sm bg-info/15 text-info underline decoration-dotted">{text}</a>
  }

  return <mark title={title} className="rounded-sm bg-info/15 text-info">{text}</mark>
}

// Walks the template, so only where a {{ref}} stood is marked, not the same text in the template's own words; null when masking moved the value off the template.
function byTemplate({ template, value, refs }: InputField, mark: Mark): ReactNode[] | null {
  const filled = new Map(refs.map(r => [r.ref, r.value]))
  const out: ReactNode[] = []
  let t = 0
  let v = 0
  for (const span of templateSpans(template)) {
    // A ref the engine kept as written, such as {{item}}, reads as its own text.
    const fill = filled.get(span.ref) ?? template.slice(span.from, span.to)
    const literal = template.slice(t, span.from)
    if (!value.startsWith(literal, v) || !value.startsWith(fill, v + literal.length)) return null
    out.push(literal)
    v += literal.length
    if (fill && filled.has(span.ref) && fill !== "****") out.push(mark(v, span.ref, fill))
    else out.push(fill)
    v += fill.length
    t = span.to
  }
  if (value.slice(v) !== template.slice(t)) return null
  out.push(template.slice(t))

  return out
}

// Marks wherever a ref's value appears, for a value that no longer lines up with its template.
function bySearch(field: InputField, mark: Mark): ReactNode[] {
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
    out.push(mark(s.from, s.ref, field.value.slice(s.from, s.to)))
    at = s.to
  }
  out.push(field.value.slice(at))

  return out
}
