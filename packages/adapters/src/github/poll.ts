export type Sighting<P> = { key: string; payload: P }

export interface PollOptions {
  intervalMs: number
  onError: (err: Error) => void
}

// Calls `look` now and every interval, firing each sighting once. The first look only primes,
// so a trigger reacts to what happens after it starts, not to the repo's history.
export function poll<P>(look: () => Promise<Sighting<P>[]>, fire: (payload: P) => void, options: PollOptions): () => void {
  const seen = new Set<string>()
  let primed = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const tick = async () => {
    try {
      for (const { key, payload } of await look()) {
        if (seen.has(key)) continue
        seen.add(key)
        if (primed && !stopped) fire(payload)
      }
      primed = true
    } catch (err) {
      options.onError(err as Error)
    }
    if (!stopped) timer = setTimeout(tick, options.intervalMs)
  }

  void tick()

  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
