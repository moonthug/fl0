import type { Message, RocketChatClient } from "./client.ts"

export interface Subscriber {
  // Gets each new message once, in any room the bot is in.
  onMessage(message: Message): void | Promise<void>
  // Gets a message the server sent again because it changed: an edit, a reaction, a reply in its thread.
  onChange?(message: Message): void | Promise<void>
  // Gets a dropped connection, a failed reconnect, or a throw from the other handlers.
  onError(error: unknown): void
  // Called once the stream is live: on subscribing, and again after every reconnect, so a subscriber can read what it missed.
  onReconnect(): void | Promise<void>
}

export interface StreamHub {
  // Returns how to stop.
  subscribe(subscriber: Subscriber): () => void
}

// The realtime API sends dates as EJSON ({ $date }), REST as ISO strings.
export const time = (v: unknown) => (v && typeof v === "object" && "$date" in v ? Number(v.$date) : typeof v === "string" ? Date.parse(v) : undefined)

// How long after ts the server may stamp _updatedAt on insert; both come from the server's clock, so host clock skew doesn't matter.
const INSERT_SLACK_MS = 1000

// A message is sent again whenever it changes (an edit, a reaction, a reply in its thread); a new one was updated only by its insert.
const isNew = (m: Message) => {
  if (m.editedAt) return false
  const ts = time(m.ts)
  const updated = time(m._updatedAt)
  return ts === undefined || updated === undefined || Number.isNaN(ts) || Number.isNaN(updated) || updated - ts < INSERT_SLACK_MS
}

// Sent again because of an edit, not because of a reaction or a reply to an older edit: the edit stamped both at once.
export const justEdited = (m: Message) => {
  const edited = time(m.editedAt)
  const updated = time(m._updatedAt)

  return edited !== undefined && updated !== undefined && !Number.isNaN(edited) && Math.abs(updated - edited) < INSERT_SLACK_MS
}

const backoffMs = (attempt: number) => Math.min(1000 * 2 ** attempt, 30_000)
// Recent ids are remembered too, in case a message arrives twice.
const SEEN = 2000

// One realtime connection shared by every subscriber; it is open while anyone is subscribed, and reopens when it drops.
export function streamHub(client: () => Promise<RocketChatClient>): StreamHub {
  const subscribers = new Set<Subscriber>()
  const seen = new Set<string>()
  let close: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let live = false
  let attempt = 0
  // Bumped on every open and on the last unsubscribe, so callbacks from an old connection are ignored.
  let generation = 0

  const each = (s: Subscriber, call: () => void | Promise<void>) => {
    void (async () => {
      try {
        if (subscribers.has(s)) await call()
      } catch (error) {
        s.onError(error)
      }
    })()
  }

  const retry = (error: unknown) => {
    close = undefined
    live = false
    for (const s of subscribers) s.onError(error)
    if (!subscribers.size) return
    timer = setTimeout(open, backoffMs(attempt++))
  }

  const open = async () => {
    timer = undefined
    const gen = ++generation
    let c: RocketChatClient
    try {
      c = await client()
    } catch (error) {
      if (gen === generation) retry(error)
      return
    }
    if (gen !== generation) return
    close = c.realtime({
      ready: () => {
        if (gen !== generation) return
        live = true
        attempt = 0
        for (const s of subscribers) each(s, () => s.onReconnect())
      },
      message: message => {
        if (gen !== generation) return
        if (!isNew(message)) {
          for (const s of subscribers) if (s.onChange) each(s, () => s.onChange!(message))

          return
        }
        if (seen.has(message._id)) return
        seen.add(message._id)
        if (seen.size > SEEN) seen.delete(seen.values().next().value!)
        for (const s of subscribers) each(s, () => s.onMessage(message))
      },
      closed: error => {
        if (gen === generation) retry(error)
      },
    })
  }

  return {
    subscribe(subscriber) {
      subscribers.add(subscriber)
      if (live) each(subscriber, () => subscriber.onReconnect())
      else if (!close && !timer && subscribers.size === 1) void open()
      return () => {
        if (!subscribers.delete(subscriber) || subscribers.size) return
        generation++
        clearTimeout(timer)
        timer = undefined
        close?.()
        close = undefined
        live = false
        attempt = 0
      }
    },
  }
}
