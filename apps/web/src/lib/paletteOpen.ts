const KEY = "fl0.palette"

// Whether the Editor's palette shows names beside its icons; a browser preference, on wherever storage is refused.
export function loadPaletteOpen(): boolean {
  try {
    return localStorage.getItem(KEY) !== "false"
  } catch {
    return true
  }
}

export function savePaletteOpen(open: boolean) {
  try {
    localStorage.setItem(KEY, String(open))
  } catch {
    // Private browsing can refuse storage; the palette still shrinks for this visit.
  }
}
