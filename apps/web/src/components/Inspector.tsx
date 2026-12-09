import type { FlowNode } from "@fl0/graph"

export function Inspector({ node, onClose }: { node: FlowNode; onClose: () => void }) {
  return (
    <aside className="w-96 shrink-0 overflow-y-auto border-l border-base-300 bg-base-200 p-4">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <span className="badge badge-outline badge-sm">{node.type}</span>
          <h2 className="mt-1 text-lg font-bold">{node.label}</h2>
        </div>
        <button type="button" className="btn btn-ghost btn-sm btn-square" onClick={onClose} aria-label="Close">✕</button>
      </div>

      {node.type === "agent" && (
        <fieldset className="fieldset">
          <legend className="fieldset-legend">Prompt</legend>
          <textarea className="textarea h-40 w-full font-mono text-xs" value={node.prompt} readOnly />

          <legend className="fieldset-legend">Skills</legend>
          <div className="flex flex-wrap gap-1">
            {node.skills.map(s => <span key={s} className="badge badge-outline badge-primary">{s}</span>)}
          </div>
        </fieldset>
      )}

      <fieldset className="fieldset">
        <legend className="fieldset-legend">Node JSON</legend>
        <pre className="overflow-x-auto rounded-box bg-base-100 p-3 text-xs">{JSON.stringify(node, null, 2)}</pre>
      </fieldset>
    </aside>
  )
}
