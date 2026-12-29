import { describe, expect, it } from "vitest"
import { AgentSlots, type SlotHolder } from "./slots.ts"

const holder = (nodeId: string, provider: SlotHolder["provider"] = "claude", runId = "run-1"): SlotHolder => ({ runId, flowId: "flow", nodeId, provider })
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

describe("AgentSlots", () => {
  it("gives out no more slots than the folder max", () => {
    const slots = new AgentSlots({ max: 2 })
    expect(slots.tryAcquire(holder("a"))).toBeDefined()
    expect(slots.tryAcquire(holder("b"))).toBeDefined()
    expect(slots.tryAcquire(holder("c"))).toBeUndefined()
    expect(slots.usage()).toEqual({ inUse: 2, max: 2, byProvider: { claude: { inUse: 2 } } })
    expect(slots.holders().map(h => h.nodeId)).toEqual(["a", "b"])
  })

  it("serves waiters in the order they became ready", async () => {
    const slots = new AgentSlots({ max: 1 })
    const first = slots.tryAcquire(holder("a"))!
    const order: string[] = []
    const b = slots.acquire(holder("b"), new AbortController().signal).then(r => (order.push("b"), r))
    const c = slots.acquire(holder("c"), new AbortController().signal).then(r => (order.push("c"), r))
    // A newcomer can't jump the queue.
    expect(slots.tryAcquire(holder("d"))).toBeUndefined()
    first()
    ;(await b)()
    ;(await c)()
    expect(order).toEqual(["b", "c"])
  })

  it("caps each Provider within the folder max, and a waiter on one Provider doesn't block another", async () => {
    const slots = new AgentSlots({ max: 3, perProvider: { claude: 1 } })
    expect(slots.tryAcquire(holder("a"))).toBeDefined()
    let got = false
    void slots.acquire(holder("b"), new AbortController().signal).then(() => (got = true))
    expect(slots.tryAcquire(holder("c", "chatgpt"))).toBeDefined()
    await tick()
    expect(got).toBe(false)
    expect(slots.usage()).toEqual({ inUse: 2, max: 3, byProvider: { claude: { inUse: 1, max: 1 }, chatgpt: { inUse: 1 } } })
  })

  it("drops a waiter whose signal aborts", async () => {
    const slots = new AgentSlots({ max: 1 })
    const release = slots.tryAcquire(holder("a"))!
    const stop = new AbortController()
    const waiting = slots.acquire(holder("b"), stop.signal)
    stop.abort("stopped")
    await expect(waiting).rejects.toBe("stopped")
    release()
    expect(slots.tryAcquire(holder("c"))).toBeDefined()
  })

  it("releases a slot only once", () => {
    const slots = new AgentSlots({ max: 2 })
    const release = slots.tryAcquire(holder("a"))!
    slots.tryAcquire(holder("b"))
    release()
    release()
    expect(slots.usage().inUse).toBe(1)
  })

  it("is unlimited when nothing is configured", () => {
    const slots = new AgentSlots({})
    for (const id of ["a", "b", "c", "d", "e"]) expect(slots.tryAcquire(holder(id))).toBeDefined()
    expect(slots.usage().max).toBeUndefined()
  })
})
