export const GRID = 16

const KEY = "fl0.snapToGrid"

// `|| 0` turns -0 into 0, so a snapped position reads the same in the Flow's JSON.
export const snap = (v: number) => Math.round(v / GRID) * GRID || 0

// Holding Alt places freely; the toggle being off wins either way.
export const snapping = (on: boolean, altHeld: boolean) => on && !altHeld

// Whether Alt is held after a window key or blur event; blur lets go, since an Alt-Tab away never sends its keyup.
export function altHeld(held: boolean, e: { type: string; key?: string }): boolean {
  if (e.type === "blur") return false
  if (e.key !== "Alt") return held
  return e.type === "keydown"
}

// Where a dragged node is saved: snapped here too, so the Flow stays on the grid whatever React Flow reports.
export function dropPosition(p: { x: number; y: number }, snapOn: boolean): { x: number; y: number } {
  return snapOn ? { x: snap(p.x), y: snap(p.y) } : { x: Math.round(p.x), y: Math.round(p.y) }
}

// A browser preference, not part of the Flow; on unless turned off, and on wherever storage is refused.
export function loadSnap(storage: Storage = localStorage): boolean {
  try {
    return storage.getItem(KEY) !== "false"
  } catch {
    return true
  }
}

export function saveSnap(on: boolean, storage: Storage = localStorage) {
  try {
    storage.setItem(KEY, String(on))
  } catch {
    // Private browsing can refuse storage; snapping still works for this visit.
  }
}
