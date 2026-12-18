import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { NOT_STARTED, processMemory } from "../adapter.ts"
import { poll, type Sighting } from "./poll.ts"

const options = { intervalMs: 1000, onError: (err: Error) => { throw err } }
const sighting = (key: string): Sighting<string> => ({ key, payload: key })

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

// Polls through each list in turn, then keeps seeing the last.
async function watch(lists: string[][], fire: (key: string) => Promise<unknown> | undefined, memory = processMemory()) {
  let at = 0
  const stop = poll(async () => (lists[Math.min(at++, lists.length - 1)] ?? []).map(sighting), fire, options, memory)
  await vi.advanceTimersByTimeAsync(options.intervalMs * (lists.length - 1))
  stop()

  return memory
}

it("takes a baseline on its first look ever, then fires once for each new sighting", async () => {
  const fired: string[] = []

  await watch([["a"], ["a", "b"], ["a", "b"]], key => Promise.resolve(fired.push(key)))

  expect(fired).toEqual(["b"])
})

it("fires on its first look for what arrived while nothing watched, when its memory outlasts the process", async () => {
  const fired: string[] = []
  const memory = await watch([["a"]], key => Promise.resolve(fired.push(key)))

  await watch([["a", "b"]], key => Promise.resolve(fired.push(key)), memory)

  expect(fired).toEqual(["b"])
})

it("offers a sighting again when no Run started for it", async () => {
  const fired: string[] = []
  let room = false

  await watch([[], ["a"], ["a"], ["a"]], key => {
    if (!room) return void (room = true)

    return Promise.resolve(fired.push(key))
  })

  expect(fired).toEqual(["a"])
})

it("forgets a sighting whose Run was accepted but never started", async () => {
  const memory = await watch([[], ["a"]], () => Promise.resolve(NOT_STARTED))

  expect(memory.has("a")).toBe(false)
})

it("counts an empty first look as the baseline", async () => {
  const fired: string[] = []
  const memory = await watch([[]], key => Promise.resolve(fired.push(key)))

  await watch([["a"]], key => Promise.resolve(fired.push(key)), memory)

  expect(fired).toEqual(["a"])
})
