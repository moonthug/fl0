import { NOT_STARTED, processMemory, type TriggerMemory } from "../adapter.ts"

export type Sighting<P> = { key: string; payload: P }

export interface PollOptions {
  intervalMs: number
  onError: (err: Error) => void
}

// Calls `look` now and every interval, firing each sighting once. The very first look only takes a baseline,
// so a trigger reacts to what happens after it was first watched, not to the repo's history.
// With a memory that outlasts the process, what arrived while nothing watched fires on the next start.
export function poll<P>(
  look: () => Promise<Sighting<P>[]>,
  fire: (payload: P) => Promise<unknown> | undefined | void,
  options: PollOptions,
  memory: TriggerMemory = processMemory(),
): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const tick = async () => {
    try {
      const sightings = await look()
      if (!memory.primed()) memory.add(sightings.map(s => s.key))

      for (const { key, payload } of sightings) {
        if (stopped) break
        if (memory.has(key)) continue
        const done = fire(payload)
        // A sighting no Run started for stays unseen, so the next look offers it again.
        if (!done) continue
        memory.add([key])
        void done.then(end => end === NOT_STARTED && memory.forget([key]), () => {})
      }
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
