import { useEffect, useState } from "react"
import { api, type Scorecard } from "./api.ts"
import { LAST } from "./scorecard.ts"

type Loaded = { flowId: string; merged: boolean } & ({ card: Scorecard } | { error: string })

// A Flow's scorecard over its last Runs, folded by graph on the server when merged; only the one asked for is returned, so a slow or failed fetch never passes off the other as it.
export function useScorecard(flowId: string, merged: boolean): { card?: Scorecard; error?: string } {
  const [loaded, setLoaded] = useState<Loaded>()

  useEffect(() => {
    let live = true
    api.scorecard(flowId, { last: LAST, merged })
      .then(card => live && setLoaded({ flowId, merged, card }))
      .catch((err: Error) => live && setLoaded({ flowId, merged, error: err.message }))

    return () => { live = false }
  }, [flowId, merged])

  if (loaded?.flowId !== flowId || loaded.merged !== merged) return {}

  return "card" in loaded ? { card: loaded.card } : { error: loaded.error }
}
