import { useEffect, useState } from "react"
import type { OutputCatalog } from "@fl0/graph"
import { api } from "./api.ts"

// Fetched once: the adapters' outputs and icons only change when the server restarts.
let catalogOnce: Promise<OutputCatalog> | undefined

// Until it loads, or if it can't, suggestions still cover agents, scripts and gates, and adapters draw the plug.
export function useCatalog(): OutputCatalog | undefined {
  const [catalog, setCatalog] = useState<OutputCatalog>()
  useEffect(() => {
    let live = true
    // A failed fetch isn't kept, so the next node opened asks again once the server is back.
    catalogOnce ??= api.catalog().catch(() => {
      catalogOnce = undefined

      return {}
    })
    void catalogOnce.then(c => live && setCatalog(c))

    return () => { live = false }
  }, [])

  return catalog
}
