import { useEffect, useRef, useState } from "react"
import { fetchAttemptLogPage, type Attempt, type AttemptLogEntry } from "./attempts.ts"

// One page read past an attempt's first: the cursor that asked for it and the one after it, if the log went on.
type Page = { from: string; entries: AttemptLogEntry[]; next?: string }

export type AttemptLog = { entries: AttemptLogEntry[]; hasMore: boolean; loadMore(): Promise<void> }

// An attempt's whole log as read so far. A Node still going is followed: each new read of its attempts reads its last page again and any after it, since lines land on later pages once the first fills.
export function useAttemptLog(runId: string, nodeId: string, attempt: Attempt | undefined, following: boolean): AttemptLog {
  // The pages read per attempt; a ref, so a read queued behind another sees what that one added.
  const read = useRef<Record<number, Page[]>>({})
  const [, rerender] = useState(0)
  // Reads one at a time, so two can't both append the same page.
  const busy = useRef<Promise<void>>(Promise.resolve())
  const key = attempt?.attempt ?? 0
  const pages = read.current[key] ?? []

  const queue = (work: (pages: Page[]) => Promise<Page[]>) => {
    const next = busy.current.then(async () => {
      read.current = { ...read.current, [key]: await work(read.current[key] ?? []) }
      rerender(n => n + 1)
    }).catch(() => {})
    busy.current = next

    return next
  }
  const fetchFrom = async (from: string): Promise<Page> => {
    const page = await fetchAttemptLogPage(runId, nodeId, from)

    return { from, entries: page.entries, ...(page.cursor && { next: page.cursor }) }
  }

  const loadMore = () => queue(async current => {
    const from = current.length ? current.at(-1)!.next : attempt?.log.cursor
    return from ? [...current, await fetchFrom(from)] : current
  })

  useEffect(() => {
    if (!following || !attempt) return
    void queue(async current => {
      // The last page read may have grown, so it is read again in place.
      const kept = current.slice(0, -1)
      let from = current.length ? current.at(-1)!.from : attempt.log.cursor
      const out = [...kept]
      while (from) {
        const page = await fetchFrom(from)
        out.push(page)
        from = page.next
      }

      return out
    })
    // A new read of the attempts is what brings new lines; the rest only says where to read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, following])

  return { entries: attempt ? [...attempt.log.entries, ...pages.flatMap(p => p.entries)] : [], hasMore: Boolean(pages.length ? pages.at(-1)!.next : attempt?.log.cursor), loadMore }
}
