import { useState } from "react"
import type { Flow } from "@fl0/graph"
import { api, type SaveResult } from "../lib/api.ts"
import type { RestoredFrom } from "../lib/draft.ts"

type Refusal = Extract<SaveResult, { ok: false }>

// Saves the draft as the server's next version; a draft with issues, or one the server refused, stays disabled until it changes.
// `restoredFrom` goes with the save so the history records it as a restore of that version.
export function SaveButton({ flow, dirty, issues, onSaved, restoredFrom }: { flow: Flow; dirty: boolean; issues: number; onSaved: (flow: Flow) => void; restoredFrom?: RestoredFrom }) {
  const [saving, setSaving] = useState(false)
  const [refused, setRefused] = useState<{ flow: Flow; refusal: Refusal }>()
  const [note, setNote] = useState("")
  const refusal = refused?.flow === flow ? refused.refusal : undefined

  async function save() {
    setSaving(true)
    try {
      const text = note.trim() || undefined
      const result = await (restoredFrom ? api.save(flow, text, restoredFrom) : api.save(flow, text))
      if (result.ok) {
        setRefused(undefined)
        setNote("")
        onSaved(result.flow)
      } else {
        setRefused({ flow, refusal: result })
      }
    } catch (err) {
      setRefused({ flow, refusal: { ok: false, status: 0, error: String(err), issues: [] } })
    } finally {
      setSaving(false)
    }
  }

  return (
    // contents puts the note in the header's own row, so it shrinks like the Flow picker and the buttons after it stay on screen.
    <div className="contents">
      <input
        type="text"
        className="input input-sm w-40 min-w-32 shrink"
        placeholder="What changed?"
        aria-label="What changed?"
        value={note}
        onChange={e => setNote(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter" && dirty && !saving && issues === 0 && refusal === undefined) void save() }}
      />
      <div className="relative shrink-0">
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={!dirty || saving || issues > 0 || refusal !== undefined}
          onClick={save}
          title={issues > 0 ? `Fix ${issues} ${issues === 1 ? "issue" : "issues"} to save` : refusal?.error}
        >
          {saving ? <span className="loading loading-spinner loading-xs" /> : null}
          Save{dirty ? (restoredFrom ? ` v${flow.version + 1}` : "") : `d · v${flow.version}`}
        </button>
        {refusal && (
          <div role="alert" className="alert alert-error absolute left-0 top-full z-50 mt-2 w-96 flex-col items-start text-sm">
            <span className="font-semibold">{refusal.error}</span>
            {refusal.issues.map(i => <span key={i.path + i.message}><code>{i.path || "(root)"}</code> {i.message}</span>)}
          </div>
        )}
      </div>
    </div>
  )
}
