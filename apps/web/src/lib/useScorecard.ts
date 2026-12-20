import { useEffect, useState } from "react"
import { api, type Scorecard } from "./api.ts"
import { LAST } from "./scorecard.ts"

// A Flow's scorecard over its last Runs, folded by graph on the server when merged; one that fails to load leaves the versions to show without it.
export function useScorecard(flowId: string, merged: boolean): Scorecard | undefined {
  // Kept with its Flow, so the toggle doesn't blank the bars but another Flow's never shows.
  const [card, setCard] = useState<{ flowId: string; card: Scorecard }>()

  useEffect(() => {
    let live = true
    api.scorecard(flowId, { last: LAST, merged }).then(next => live && setCard({ flowId, card: next })).catch(() => {})

    return () => { live = false }
  }, [flowId, merged])

  return card?.flowId === flowId ? card.card : undefined
}
