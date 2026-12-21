import { ArrowRight, Check, GitFork, History, Play, X } from "lucide-react"
import { useMemo, useState } from "react"
import { Id, copyFlow, type Flow } from "@fl0/graph"
import { api } from "../lib/api.ts"
import type { VersionRef } from "../lib/versions.ts"

type Props = {
  fromId: string
  version: VersionRef
  // The old version's graph, so the dialog can show which triggers the copy makes manual before it is saved.
  flow: Flow
  // The ids of the Flows in the folder, to say an id is taken before the server does.
  taken: string[]
  onClose(): void
  onSaved(id: string): void
}

// Saves an old version as v1 of a new Flow; the server writes it, refuses an id that exists, and makes adapter and cron triggers manual.
export function SaveAsNewFlowDialog({ fromId, version, flow, taken, onClose, onSaved }: Props) {
  const [id, setId] = useState(`${fromId}-copy`)
  const [name, setName] = useState(`${flow.name} (copy)`)
  const [saving, setSaving] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const { changedTriggers } = useMemo(() => copyFlow(flow, id), [flow, id])
  const parsed = Id.safeParse(id)
  const problem = !parsed.success ? parsed.error.issues[0]!.message : taken.includes(id) ? "taken" : undefined

  async function save() {
    setSaving(true)
    setRefusal(undefined)
    try {
      const result = await api.copyVersion(fromId, version.version, id, { hash: version.hash, name: name.trim() || undefined })
      if (result.ok) onSaved(result.flow.id)
      else setRefusal(result.error)
    } catch (err) {
      setRefusal(String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog open className="modal modal-open" aria-label={`Save v${version.version} as a new Flow`}>
      <div className="modal-box flex max-w-lg flex-col gap-4">
        <div className="flex items-center gap-2">
          <GitFork size={16} aria-hidden />
          <h3 className="flex-1 text-lg font-bold">Save v{version.version} as a new Flow</h3>
          <button type="button" className="btn btn-ghost btn-sm btn-square" onClick={onClose} aria-label="Close"><X size={16} aria-hidden /></button>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-sm font-semibold">New id</span>
          <span className={problem ? "input input-error w-full font-mono" : "input input-primary w-full font-mono"}>
            <input aria-label="New id" className="grow" value={id} onChange={e => { setId(e.target.value); setRefusal(undefined) }} autoFocus />
            {problem ? <span className="text-xs text-error">{problem}</span> : <span className="flex items-center gap-1 text-xs text-success"><Check size={12} aria-hidden />free</span>}
          </span>
          <span className="text-xs opacity-70">Writes <code>flows/{id}.json</code> at v1, with v{version.version}'s graph.</span>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-sm font-semibold">Name</span>
          <input aria-label="Name" className="input w-full" value={name} onChange={e => setName(e.target.value)} />
        </label>

        {changedTriggers.length > 0 && (
          <div className="flex flex-col gap-1">
            <span className="flex items-center gap-2 text-sm font-semibold">Triggers made manual<span className="badge badge-sm badge-warning badge-soft">{changedTriggers.length}</span></span>
            <ul className="rounded-box border border-base-300 p-3 text-sm">
              {changedTriggers.map(t => (
                <li key={t.nodeId} className="flex items-center gap-2">
                  <span className="font-semibold">{t.label}</span>
                  <span className="font-mono text-xs opacity-70">{t.from}</span>
                  <ArrowRight size={12} aria-hidden />
                  <Play size={12} aria-hidden /><span className="font-mono text-xs">manual</span>
                </li>
              ))}
              <li className="mt-1 text-xs opacity-70">So the copy can't pick up {fromId}'s events. Start it by hand, or change the trigger after saving.</li>
            </ul>
          </div>
        )}

        <p className="flex items-center gap-2 text-xs opacity-80">
          <History size={12} aria-hidden />History:<span className="badge badge-sm badge-outline badge-success">restore</span>
          <span className="font-mono">parent {fromId} v{version.version}</span>
        </p>

        {refusal && <p role="alert" className="text-sm text-error">{refusal}</p>}

        <div className="flex gap-2">
          <button type="button" className="btn btn-primary btn-sm" disabled={problem !== undefined || saving} onClick={save}>
            {saving ? <span className="loading loading-spinner loading-xs" /> : <GitFork size={14} aria-hidden />}Save as new Flow
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </dialog>
  )
}
