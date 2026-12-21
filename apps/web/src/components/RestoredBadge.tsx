import { RotateCcw } from "lucide-react"

// The header's mark that the draft holds an old version's graph until it is saved; it keeps its full text, so other controls give way first.
export function RestoredBadge({ version }: { version: number }) {
  return (
    <span className="badge badge-outline badge-info shrink-0 gap-1 whitespace-nowrap">
      <RotateCcw size={12} aria-hidden />restored from v{version}
    </span>
  )
}
