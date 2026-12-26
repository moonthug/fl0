import { useEffect, useRef, useState } from "react"
import { fetchAttemptLogPage, type Attempt, type AttemptLogEntry } from "./attempts.ts"

// One page read past an attempt's first: the cursor that asked for it and the one after it, if the log went on.
type Page = { from: string; entries: AttemptLogEntry[]; next?: string }

const isError = (e: AttemptLogEntry) => e.kind === "tool-result" && e.error === true

export type AttemptLog = {
  entries: AttemptLogEntry[]
  hasMore: boolean
  // Why the last read failed, until a read of this attempt works.
  error?: string
  loadMore(): Promise<void>
  retry(): Promise<void>
  // Reads to the end of the log and gives all of it; throws when a page can't be read.
  readAll(): Promise<AttemptLogEntry[]>
}

// An attempt's whole log as read so far. A Node still going is followed: each new read of its attempts reads its last page again and any after it, since lines land on later pages once the first fills.
export function useAttemptLog(runId: string, nodeId: string, attempt: Attempt | undefined, following: boolean): AttemptLog {
  // The pages read per attempt; a ref, so a read queued behind another sees what that one added.
  const read = useRef<Record<number, Page[]>>({})
  const [, rerender] = useState(0)
  // Reads one at a time, so two can't both append the same page.
  const busy = useRef<Promise<void>>(Promise.resolve())
  const key = attempt?.attempt ?? 0
  const pages = read.current[key] ?? []

  // The read that failed per attempt, kept so retry asks again from where it stopped.
  const failed = useRef<Record<number, { message: string; again(): Promise<void> }>>({})

  // save keeps each page as it lands, so a failure part way loses none already read.
  const queue = (work: (pages: Page[], save: (pages: Page[]) => void) => Promise<Page[]>) => {
    const run = (): Promise<void> => {
      const next = busy.current.then(async () => {
        const save = (pages: Page[]) => { read.current = { ...read.current, [key]: pages } }
        try {
          save(await work(read.current[key] ?? [], save))
          const { [key]: _, ...rest } = failed.current
          failed.current = rest
        } catch (err) {
          failed.current = { ...failed.current, [key]: { message: (err as Error).message, again: run } }
        }
        rerender(n => n + 1)
      })
      busy.current = next

      return next
    }

    return run()
  }
  const fetchFrom = async (from: string): Promise<Page> => {
    const page = await fetchAttemptLogPage(runId, nodeId, from)

    return { from, entries: page.entries, ...(page.cursor && { next: page.cursor }) }
  }

  const loadMore = () => queue(async current => {
    const from = current.length ? current.at(-1)!.next : attempt?.log.cursor
    return from ? [...current, await fetchFrom(from)] : current
  })

  // Reads on from the last page read, that page again included as it may have grown, until stop says enough or the log ends.
  const readOn = (stop: (page: Page) => boolean) => queue(async (current, save) => {
    const out = current.slice(0, -1)
    let from = current.length ? current.at(-1)!.from : attempt?.log.cursor
    while (from) {
      const page = await fetchFrom(from)
      out.push(page)
      save([...out])
      if (stop(page)) break
      from = page.next
    }

    return out
  })

  const wasFollowing = useRef(following)
  const searched = useRef(new Set<number>())
  useEffect(() => {
    const ended = wasFollowing.current && !following
    wasFollowing.current = following
    if (!attempt) return
    // A Node still going, or one that just ended, is read to the end: its last lines may have landed after the last read.
    if (following || ended) return void readOn(() => false)
    // A failure is opened for its first error, which a long log puts past the first page.
    const failed = attempt.outcome.kind === "failed" || attempt.outcome.kind === "retrying"
    if (!failed || searched.current.has(attempt.attempt)) return
    searched.current.add(attempt.attempt)
    if (!attempt.log.entries.some(isError)) void readOn(page => page.entries.some(isError))
    // A new read of the attempts is what brings new lines; the rest only says where to read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, following])

  const entriesOf = (pages: Page[]) => (attempt ? [...attempt.log.entries, ...pages.flatMap(p => p.entries)] : [])
  const retry = () => failed.current[key]?.again() ?? Promise.resolve()
  const readAll = async () => {
    await readOn(() => false)
    const failure = failed.current[key]
    if (failure) throw new Error(failure.message)

    return entriesOf(read.current[key] ?? [])
  }

  return { entries: entriesOf(pages), hasMore: Boolean(pages.length ? pages.at(-1)!.next : attempt?.log.cursor), error: failed.current[key]?.message, loadMore, retry, readAll }
}
