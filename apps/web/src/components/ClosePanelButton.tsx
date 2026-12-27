import { PanelRightClose } from "lucide-react"

// On a right-hand panel itself: closes it by clearing what is selected, so selecting something opens it again.
export function ClosePanelButton({ onClose }: { onClose(): void }) {
  return (
    <button type="button" className="btn btn-ghost btn-sm btn-square shrink-0" onClick={onClose} aria-label="Close panel" title="Close panel">
      <PanelRightClose size={16} aria-hidden />
    </button>
  )
}
