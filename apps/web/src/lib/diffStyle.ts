import type { DiffState } from "./versions.ts"

// One glyph per diff state, shared by the canvas, its Nodes and the change table.
export const GLYPH: Record<DiffState, string> = { added: "＋", changed: "～", removed: "－" }
// Full class strings per state, so Tailwind sees them whole.
export const STATE_BADGE: Record<DiffState, string> = {
  added: "badge badge-sm badge-soft badge-success",
  changed: "badge badge-sm badge-soft badge-warning",
  removed: "badge badge-sm badge-soft badge-error",
}
