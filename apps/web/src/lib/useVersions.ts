import { useCallback, useEffect, useMemo, useState } from "react"
import { diffFlows, Flow, type FlowDiff } from "@fl0/graph"
import { api, type VersionSummary } from "./api.ts"
import { defaultPair, versionRows, type VersionRef, type VersionRow } from "./versions.ts"

export type Pair = { before: VersionRef; after: VersionRef }

type Graphs = { before: Flow; after: Flow }

// A Flow's history a page at a time, the two versions picked from it, their graphs and the diff between them, worked out here in the browser.
// more says the server holds older versions; loadMore reads the next page of them.
export function useVersions(flowId: string) {
  const [loaded, setLoaded] = useState<{ flowId: string; summaries: VersionSummary[]; next?: string }>()
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string>()
  // Apart from the list's error, so a version that fails to load leaves the list and pickers to choose another pair.
  const [graphError, setGraphError] = useState<string>()
  const [pair, setPair] = useState<Pair>()
  const [graphs, setGraphs] = useState<Graphs & { pair: Pair }>()

  useEffect(() => {
    let live = true
    setLoaded(undefined)
    setPair(undefined)
    api.versions(flowId)
      .then(page => {
        if (!live) return
        setLoaded({ flowId, summaries: page.items, ...(page.next && { next: page.next }) })
        setPair(defaultPair(versionRows(page.items)))
      })
      .catch((err: Error) => live && setError(err.message))

    return () => { live = false }
  }, [flowId])

  // Rows are worked out over every page held, so a graph seen again on an older page is still marked the same.
  const current = loaded?.flowId === flowId ? loaded : undefined
  const rows = useMemo<VersionRow[] | undefined>(() => current && versionRows(current.summaries), [current])

  const loadMore = useCallback(() => {
    if (!current?.next || loadingMore) return
    setLoadingMore(true)
    api.versions(flowId, current.next)
      .then(page => setLoaded(held => (held?.flowId === flowId ? { flowId, summaries: [...held.summaries, ...page.items], ...(page.next && { next: page.next }) } : held)))
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoadingMore(false))
  }, [flowId, current, loadingMore])

  useEffect(() => {
    setGraphError(undefined)
    if (!pair) return
    let live = true
    Promise.all([api.version(flowId, pair.before.version, pair.before.hash), api.version(flowId, pair.after.version, pair.after.hash)])
      .then(([before, after]) => {
        if (!live) return
        // The history keeps graphs that no longer parse; say so rather than let diffFlows throw while drawing.
        const read = (detail: { version: number; flow: unknown }) => {
          const parsed = Flow.safeParse(detail.flow)
          if (!parsed.success) throw new Error(`v${detail.version} no longer reads as a Flow`)
          return parsed.data
        }
        setGraphs({ before: read(before), after: read(after), pair })
      })
      .catch((err: Error) => live && setGraphError(err.message))

    return () => { live = false }
  }, [flowId, pair])

  // Graphs fetched for an earlier pick are not shown against the current one.
  const shown = graphs && graphs.pair === pair ? graphs : undefined
  const diff = useMemo<FlowDiff | undefined>(() => shown && diffFlows(shown.before, shown.after), [shown])

  return { rows, error, graphError, pair, setPair, graphs: shown, diff, more: Boolean(current?.next), loadingMore, loadMore }
}
