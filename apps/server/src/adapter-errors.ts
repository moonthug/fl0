type Listener = (adapter: string, source: string, error: unknown) => void

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Where the adapters report a trigger that failed to poll: printed as before, or handed to whoever listens, as fl0 watch does for the Logs page.
export class AdapterErrors {
  private readonly listeners = new Set<Listener>()

  constructor(private readonly print: (line: string) => void = console.error) {}

  report(adapter: string, source: string, error: unknown) {
    if (!this.listeners.size) return this.print(`${adapter} ${source}: ${messageOf(error)}`)
    for (const listener of this.listeners) listener(adapter, source, error)
  }

  listen(listener: Listener): () => void {
    this.listeners.add(listener)

    return () => void this.listeners.delete(listener)
  }
}
