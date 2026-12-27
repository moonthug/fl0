import type { ReleaseSource } from "./releases.ts"

// The release this fl0 runs from, absent in a development checkout; `latest` and its page only when a newer one is out.
export type VersionInfo = { version?: string; latest?: string; url?: string }

const HOUR = 60 * 60 * 1000
// Sooner after a failure, such as a laptop that was offline, but never on every page load: GitHub allows 60 reads an hour without a login.
const RETRY = 10 * 60 * 1000

const parts = (tag: string) => tag.replace(/^v/, "").split(".").map(Number)

// By number, so v0.100 is newer than v0.99.
export function isNewer(tag: string, than: string): boolean {
  const [a, b] = [parts(tag), parts(than)]
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0]
    if (x !== y) return x > y
  }

  return false
}

type Source = Pick<ReleaseSource, "latest"> & { page(tag: string): string }

// Asks where releases come from for the newest, at most once an hour however many canvases are open.
export class VersionCheck {
  private latest?: string
  private nextAt = 0
  private asking?: Promise<void>

  constructor(
    private readonly version: string | undefined,
    // Built only when asked, as working out the repo can fail, and a checkout never asks.
    private readonly source: () => Source,
    private readonly now: () => number = Date.now,
  ) {}

  async read(): Promise<VersionInfo> {
    if (!this.version) return {}
    if (this.now() >= this.nextAt) await (this.asking ??= this.ask().finally(() => (this.asking = undefined)))
    if (!this.latest || !isNewer(this.latest, this.version)) return { version: this.version }

    return { version: this.version, latest: this.latest, url: this.source().page(this.latest) }
  }

  // A failed check keeps the last answer: not knowing of a new release is no reason to break the header.
  private async ask() {
    try {
      this.latest = await this.source().latest()
      this.nextAt = this.now() + HOUR
    } catch {
      this.nextAt = this.now() + RETRY
    }
  }
}
