import type { ProviderId } from "@fl0/graph"

// Who holds, or waits for, one agent slot.
export type SlotHolder = { runId: string; flowId: string; nodeId: string; provider: ProviderId }

export type SlotLimits = { max?: number; perProvider?: Partial<Record<ProviderId, number>> }

export type SlotUsage = { inUse: number; max?: number; byProvider: Partial<Record<ProviderId, { inUse: number; max?: number }>> }

type Waiter = { holder: SlotHolder; grant: (release: () => void) => void }

// One pool of agent slots shared by every Run a process drives, so Runs side by side can't start more agents than the folder allows.
export class AgentSlots {
  private readonly held: SlotHolder[] = []
  private readonly queue: Waiter[] = []

  constructor(private readonly limits: SlotLimits) {}

  // A slot now if one is free and no earlier waiter could take it, else undefined.
  tryAcquire(holder: SlotHolder): (() => void) | undefined {
    if (!this.fits(holder) || this.queue.some(w => this.blocks(w.holder, holder))) return undefined

    return this.take(holder)
  }

  // Resolves with a slot once one frees up, in the order waiters arrived; rejects with the signal's reason if it aborts first.
  acquire(holder: SlotHolder, signal: AbortSignal): Promise<() => void> {
    const now = this.tryAcquire(holder)
    if (now) return Promise.resolve(now)
    if (signal.aborted) return Promise.reject(signal.reason)

    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        holder,
        grant: release => {
          signal.removeEventListener("abort", onAbort)
          resolve(release)
        },
      }
      const onAbort = () => {
        const at = this.queue.indexOf(waiter)
        if (at >= 0) this.queue.splice(at, 1)
        reject(signal.reason)
        // A waiter that leaves may have been all that held back a later one.
        this.serve()
      }
      signal.addEventListener("abort", onAbort, { once: true })
      this.queue.push(waiter)
    })
  }

  // Nothing held and nobody waiting, so the pool can be dropped.
  idle(): boolean {
    return !this.held.length && !this.queue.length
  }

  holders(): SlotHolder[] {
    return [...this.held]
  }

  usage(): SlotUsage {
    const byProvider: SlotUsage["byProvider"] = {}
    for (const [provider, max] of Object.entries(this.limits.perProvider ?? {}) as [ProviderId, number][]) byProvider[provider] = { inUse: 0, max }
    for (const h of this.held) byProvider[h.provider] = { ...byProvider[h.provider], inUse: (byProvider[h.provider]?.inUse ?? 0) + 1 }

    return { inUse: this.held.length, ...(this.limits.max !== undefined && { max: this.limits.max }), byProvider }
  }

  private fits(holder: SlotHolder): boolean {
    const { max, perProvider } = this.limits
    if (max !== undefined && this.held.length >= max) return false
    const cap = perProvider?.[holder.provider]

    return cap === undefined || this.held.filter(h => h.provider === holder.provider).length < cap
  }

  // An earlier waiter goes first unless only its own Provider's cap holds it back, which a newcomer on another Provider doesn't share.
  private blocks(earlier: SlotHolder, later: SlotHolder): boolean {
    const { max } = this.limits
    if (earlier.provider === later.provider) return true

    return max !== undefined && this.held.length >= max
  }

  private take(holder: SlotHolder): () => void {
    this.held.push(holder)
    let released = false

    return () => {
      if (released) return
      released = true
      this.held.splice(this.held.indexOf(holder), 1)
      this.serve()
    }
  }

  private serve() {
    for (let i = 0; i < this.queue.length; ) {
      const waiter = this.queue[i]!
      if (this.fits(waiter.holder) && !this.queue.slice(0, i).some(w => this.blocks(w.holder, waiter.holder))) {
        this.queue.splice(i, 1)
        waiter.grant(this.take(waiter.holder))
      } else i++
    }
  }
}
