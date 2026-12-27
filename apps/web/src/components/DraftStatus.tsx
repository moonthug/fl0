import { CircleAlert, CircleCheck } from "lucide-react"
import type { RestoredFrom } from "../lib/draft.ts"
import { RestoredBadge } from "./RestoredBadge.tsx"

// How the Editor's draft stands: whether it is valid, and whether it is saved. A restored draft is unsaved by definition, so its badge says that instead.
export function DraftStatus({ issues, dirty, version, restoredFrom }: { issues: number; dirty: boolean; version: number; restoredFrom?: RestoredFrom }) {
  return (
    <span role="status" aria-label="Draft" className="flex shrink-0 items-center gap-1.5 text-sm whitespace-nowrap text-base-content/60">
      {issues > 0
        ? <span className="flex items-center gap-1 text-error"><CircleAlert size={14} aria-hidden />{issues} {issues === 1 ? "issue" : "issues"}</span>
        : <span title="No issues"><CircleCheck size={14} className="text-success" aria-label="Valid" /></span>}
      {restoredFrom ? <RestoredBadge version={restoredFrom.version} /> : dirty || version === 0 ? "Unsaved" : `Saved · v${version}`}
    </span>
  )
}
