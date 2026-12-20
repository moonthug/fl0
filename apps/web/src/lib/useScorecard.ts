import { useEffect, useState } from "react"
import { api, type Scorecard } from "./api.ts"

// A Flow's scorecard, fetched once per Flow; a scorecard that fails to load leaves the versions to show without it.
export function useScorecard(flowId: string): Scorecard | undefined {
  const [card, setCard] = useState<Scorecard>()

  useEffect(() => {
    let live = true
    setCard(undefined)
    api.scorecard(flowId).then(next => live && setCard(next)).catch(() => {})

    return () => { live = false }
  }, [flowId])

  return card
}
