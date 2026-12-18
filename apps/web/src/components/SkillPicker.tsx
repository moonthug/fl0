import { useEffect, useState } from "react"
import { api } from "../lib/api.ts"
import { setPinned, skillRows, type SkillInfo, type SkillRow } from "../lib/skills.ts"
import { FieldLegend } from "./FieldLegend.tsx"

type Props = { pinned: string[]; onChange(next: string[]): void; issues?: string[]; description?: string }

// Full class strings, so Tailwind sees each one.
const SOURCE_BADGE = { repo: "badge badge-sm badge-soft badge-info", library: "badge badge-sm badge-outline" }

// Lists what the server can resolve now, so it is fetched each time an agent node is opened rather than cached.
export function SkillPicker({ pinned, onChange, issues = [], description }: Props) {
  const [available, setAvailable] = useState<SkillInfo[]>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    let live = true
    api.skills().then(s => live && setAvailable(s), (e: Error) => live && setError(e.message))

    return () => { live = false }
  }, [])

  // Until the list arrives nothing can be called missing, so pinned names show without a flag.
  const rows: SkillRow[] = available ? skillRows(available, pinned) : pinned.map(name => ({ name, source: "library" as const, overrides: false, pinned: true, missing: false as const }))

  return (
    <fieldset className="fieldset">
      <FieldLegend label="Skills" optional description={description} />
      {error && <p className="label whitespace-normal text-error" role="alert">Couldn't list skills: {error}</p>}
      {!available && !error && <span className="loading loading-dots loading-sm" aria-label="Loading skills" />}
      {available && rows.length === 0 && <p className="label">No skills in this repo's .claude/skills or the fl0 library.</p>}
      <ul className="flex flex-col gap-1" aria-label="Skills">
        {rows.map(row => <Row key={row.name} row={row} known={!!available} toggle={on => onChange(setPinned(pinned, row.name, on))} />)}
      </ul>
      {issues.map(m => <p key={m} className="label whitespace-normal text-error" role="alert">{m}</p>)}
    </fieldset>
  )
}

function Row({ row, known, toggle }: { row: SkillRow; known: boolean; toggle(on: boolean): void }) {
  const id = `skill-${row.name}`

  return (
    <li className="flex items-start gap-2 rounded-box p-1 hover:bg-base-300">
      <input id={id} type="checkbox" className={`checkbox checkbox-sm mt-0.5 ${row.missing ? "checkbox-error" : "checkbox-primary"}`} checked={row.pinned} onChange={e => toggle(e.target.checked)} />
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
        <span className="flex flex-wrap items-center gap-1">
          <span className={`font-mono text-sm ${row.missing ? "text-error line-through" : ""}`}>{row.name}</span>
          {row.missing && <span className="badge badge-sm badge-error" title="Pinned, but neither the repo nor the library has this skill now">not found</span>}
          {known && !row.missing && <span className={SOURCE_BADGE[row.source]}>{row.source}</span>}
          {!row.missing && row.overrides && <span className="badge badge-sm badge-outline badge-warning" title="The repo's skill is used in place of the library's skill of the same name">overrides library</span>}
        </span>
        {!row.missing && row.description && <span className="block text-xs opacity-60">{row.description}</span>}
        {row.missing && <span className="block text-xs text-error">Removed since it was pinned; untick to unpin it.</span>}
      </label>
    </li>
  )
}
