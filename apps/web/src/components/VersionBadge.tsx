import { CircleArrowUp } from "lucide-react"
import type { VersionInfo } from "../lib/api.ts"

// The fl0 release in use, and an icon to the notes of a newer one; nothing until the server has said, or in a development checkout.
export function VersionBadge({ info }: { info?: VersionInfo }) {
  if (!info?.version) return null
  const tip = `${info.latest} is out: run fl0 release, then restart fl0`

  return (
    <span className="flex shrink-0 items-center gap-1 font-mono text-xs text-base-content/60">
      {info.version}
      {info.latest && (
        <span className="tooltip tooltip-bottom z-50" data-tip={tip}>
          <a href={info.url} target="_blank" rel="noreferrer" className="block text-success" aria-label={tip}><CircleArrowUp size={16} aria-hidden /></a>
        </span>
      )}
    </span>
  )
}
