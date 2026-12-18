import { Folder as FolderIcon } from "lucide-react"
import type { Folder } from "../lib/folder.ts"

// The folder this canvas belongs to, by name, with the whole path on hover or focus; nothing until the server has said.
export function FolderBadge({ folder }: { folder?: Folder }) {
  if (!folder) return null

  return (
    // The name is capped and cut with an ellipsis, so a long one takes no more of the header; z-50 keeps the path above the page below.
    <div className="tooltip tooltip-bottom z-50 shrink-0 before:break-all" data-tip={folder.path}>
      <span tabIndex={0} className="badge badge-soft badge-sm max-w-24 gap-1 font-mono sm:max-w-48" aria-label={`Folder ${folder.path}`}>
        <FolderIcon className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{folder.name}</span>
      </span>
    </div>
  )
}
