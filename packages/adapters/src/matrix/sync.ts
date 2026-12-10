import type { MatrixClient, SyncEvent } from "./client.ts"

// Each joined room's new timeline events, by room id; limited means older ones were skipped.
export type Timelines = Record<string, { events: SyncEvent[]; limited: boolean }>

export interface Subscriber {
  // Gets each sync's new events once the first sync has primed.
  onSync(timelines: Timelines): void | Promise<void>
  // Gets a failed sync, or a throw from onSync.
  onError(error: unknown): void
}

export interface SyncHub {
  // Returns how to stop.
  subscribe(subscriber: Subscriber): () => void
}

// One /sync per tick shared by every subscriber; it runs while anyone is subscribed.
export function syncHub(client: () => Promise<MatrixClient>, intervalSec: number): SyncHub {
  const subscribers = new Set<Subscriber>()
  let since: string | undefined
  let busy = false
  let timer: ReturnType<typeof setInterval> | undefined

  const run = async () => {
    // A slow homeserver must not stack syncs on top of each other.
    if (busy || !subscribers.size) return
    busy = true
    try {
      const res = await (await client()).sync(since, 0)
      // The first sync only primes, so a restart doesn't replay old messages.
      const primed = since !== undefined
      since = res.next_batch
      if (!primed) return
      const timelines: Timelines = {}
      for (const [room, { timeline }] of Object.entries(res.rooms?.join ?? {})) {
        timelines[room] = { events: timeline?.events ?? [], limited: timeline?.limited ?? false }
      }
      await Promise.all([...subscribers].map(async s => {
        try {
          if (subscribers.has(s)) await s.onSync(timelines)
        } catch (error) {
          s.onError(error)
        }
      }))
    } catch (error) {
      for (const s of subscribers) s.onError(error)
    } finally {
      busy = false
    }
  }

  return {
    subscribe(subscriber) {
      subscribers.add(subscriber)
      if (!timer) {
        timer = setInterval(run, intervalSec * 1000)
        void run()
      }
      return () => {
        subscribers.delete(subscriber)
        if (subscribers.size || !timer) return
        clearInterval(timer)
        timer = undefined
        // A restarted loop primes again, as a fresh watcher always has.
        since = undefined
      }
    },
  }
}

// One hub per interval, so everything polling at the same pace shares a sync.
export function syncHubs(client: () => Promise<MatrixClient>) {
  const hubs = new Map<number, SyncHub>()
  return (intervalSec: number) => {
    let hub = hubs.get(intervalSec)
    if (!hub) hubs.set(intervalSec, (hub = syncHub(client, intervalSec)))
    return hub
  }
}
