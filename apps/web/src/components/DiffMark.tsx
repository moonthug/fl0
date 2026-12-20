import type { DiffState } from "../lib/versions.ts"

// Full class strings per state, so Tailwind sees them whole.
const DIFF_RING: Record<DiffState, string> = {
  added: "border-success",
  changed: "border-warning",
  removed: "border-error border-dashed opacity-60",
}
const DIFF_BADGE: Record<DiffState, string> = {
  added: "bg-success text-success-content",
  changed: "bg-warning text-warning-content",
  removed: "bg-error text-error-content",
}
const DIFF_GLYPH: Record<DiffState, string> = { added: "＋", changed: "～", removed: "－" }

// A ring round the Node and a glyph on its corner, for the compare canvas; kept out of nodes/, where a dash means running.
export function DiffMark({ state, radius }: { state: DiffState; radius: number }) {
  return (
    <div data-diff={state} className={`pointer-events-none absolute -inset-1 border-2 ${DIFF_RING[state]}`} style={{ borderRadius: radius + 4 }}>
      <span aria-label={state} className={`absolute -top-2 -right-2 grid size-4 place-items-center rounded-full text-[10px] leading-none font-bold ${DIFF_BADGE[state]}`}>{DIFF_GLYPH[state]}</span>
    </div>
  )
}
