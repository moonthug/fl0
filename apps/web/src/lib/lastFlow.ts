const KEY = "fl0.lastFlow"

// The Flow the Editor last had open, which it opens again when no Flow is named; kept by the browser, so a reload doesn't lose it.
export function loadLastFlow(storage: Storage = localStorage): string | undefined {
  try {
    return storage.getItem(KEY) ?? undefined
  } catch {
    return undefined
  }
}

export function saveLastFlow(id: string, storage: Storage = localStorage) {
  try {
    storage.setItem(KEY, id)
  } catch {
    // Private browsing can refuse storage; the first Flow opens instead.
  }
}
