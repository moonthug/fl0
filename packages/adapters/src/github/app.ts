import { createPrivateKey, sign, type KeyObject } from "node:crypto"
import { readFileSync } from "node:fs"
import { expandHome } from "../settings.ts"

export interface GithubAppDeps {
  fetch?: typeof fetch
  now?: () => number
  readFile?: (path: string) => string
}

export type Identity = { name: string; email: string }

const API = "https://api.github.com"
// Tokens last an hour; a fresh one is fetched this long before expiry so a gh call never carries a stale one.
const REFRESH_MS = 5 * 60_000

type Token = { token: string; expiresAt: number }

// fl0's own GitHub App: signs JWTs with its key and trades them for installation tokens, so fl0 acts as <app>[bot].
export class GithubApp {
  private readonly fetch: typeof fetch
  private readonly now: () => number
  private readonly installations = new Map<string, Promise<string>>()
  private readonly tokens = new Map<string, Promise<Token>>()
  private identityPromise?: Promise<Identity>

  constructor(readonly appId: string, private readonly key: KeyObject, private readonly installation?: string, deps: GithubAppDeps = {}) {
    this.fetch = deps.fetch ?? globalThis.fetch
    this.now = deps.now ?? Date.now
  }

  static fromEnv(env: Record<string, string | undefined>, deps: GithubAppDeps = {}): GithubApp | undefined {
    const id = env.FL0_GITHUB_APP_ID
    const keyPath = env.FL0_GITHUB_APP_KEY
    if (!id && !keyPath) return undefined
    if (!id) throw new Error("github: FL0_GITHUB_APP_KEY is set but FL0_GITHUB_APP_ID isn't; set both to act as the GitHub App")
    if (!keyPath) throw new Error("github: FL0_GITHUB_APP_ID is set but FL0_GITHUB_APP_KEY isn't; set it to the path of the App's .pem key")

    let pem: string
    try {
      pem = (deps.readFile ?? (p => readFileSync(p, "utf8")))(expandHome(keyPath))
    } catch {
      throw new Error(`github: FL0_GITHUB_APP_KEY points at ${keyPath}, which can't be read`)
    }

    let key: KeyObject
    try {
      key = createPrivateKey(pem)
    } catch {
      // The parse error can quote the file, so it is dropped.
      throw new Error(`github: FL0_GITHUB_APP_KEY points at ${keyPath}, which isn't a valid private key .pem`)
    }

    const installation = env.FL0_GITHUB_APP_INSTALLATION || undefined
    // It goes into an API path, so anything but an id would point the App's JWT at another endpoint.
    if (installation && !/^\d+$/.test(installation)) {
      throw new Error(`github: FL0_GITHUB_APP_INSTALLATION is ${installation}, which isn't an installation id; use the number from the App's installation URL, or unset it to look it up from the repo`)
    }

    return new GithubApp(id, key, installation, deps)
  }

  jwt(): string {
    const now = Math.floor(this.now() / 1000)
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
    // iat is backdated a minute for clock drift; GitHub caps exp at 10 minutes after it.
    const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 540, iss: this.appId })}`

    return `${unsigned}.${sign("sha256", Buffer.from(unsigned), this.key).toString("base64url")}`
  }

  installationId(repo: string): Promise<string> {
    if (this.installation) return Promise.resolve(this.installation)
    let id = this.installations.get(repo)
    if (!id) {
      id = this.api<{ id: number }>("GET", `/repos/${repo}/installation`, {
        errors: { 404: `github: the GitHub App ${this.appId} isn't installed on ${repo}; install it or set FL0_GITHUB_APP_INSTALLATION` },
      })
        .then(r => String(r.id))
      id.catch(() => this.installations.delete(repo))
      this.installations.set(repo, id)
    }

    return id
  }

  async token(repo: string): Promise<string> {
    const cached = this.tokens.get(repo)
    if (cached) {
      const current = await cached.catch(() => undefined)
      if (current && this.now() < current.expiresAt - REFRESH_MS) return current.token
      // Another caller may already have replaced it while this one waited.
      if (this.tokens.get(repo) !== cached) return this.token(repo)
    }

    // One shared promise, so concurrent callers don't each mint a token.
    const minting = this.mint(repo)
    minting.catch(() => this.tokens.delete(repo))
    this.tokens.set(repo, minting)

    return (await minting).token
  }

  // Each token covers only its own repo, and asking for that repo makes GitHub say when the installation doesn't cover it.
  private async mint(repo: string): Promise<Token> {
    const installation = await this.installationId(repo)
    const configured = this.installation ? " (FL0_GITHUB_APP_INSTALLATION)" : ""
    const r = await this.api<{ token: string; expires_at: string }>("POST", `/app/installations/${installation}/access_tokens`, {
      body: { repositories: [repo.split("/")[1]] },
      errors: {
        404: this.installation
          ? `github: FL0_GITHUB_APP_INSTALLATION is ${installation}, which isn't an installation of the GitHub App ${this.appId}`
          : `github: the GitHub App ${this.appId} isn't installed on ${repo}; install it or set FL0_GITHUB_APP_INSTALLATION`,
        422: `github: the GitHub App ${this.appId}'s installation ${installation}${configured} doesn't cover ${repo}; add the repo to it or fix FL0_GITHUB_APP_INSTALLATION`,
      },
    })

    return { token: r.token, expiresAt: Date.parse(r.expires_at) }
  }

  identity(): Promise<Identity> {
    this.identityPromise ??= (async () => {
      const { slug } = await this.api<{ slug: string }>("GET", "/app")
      const login = `${slug}[bot]`
      // GitHub accepts an App JWT only on /app endpoints; the bot's public profile needs no auth.
      const user = await this.api<{ id: number }>("GET", `/users/${encodeURIComponent(login)}`, { auth: false })

      return { name: login, email: `${user.id}+${login}@users.noreply.github.com` }
    })()
    this.identityPromise.catch(() => { this.identityPromise = undefined })

    return this.identityPromise
  }

  private async api<T>(method: string, path: string, options: { body?: object; errors?: Record<number, string>; auth?: boolean } = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }
    if (options.auth !== false) headers.Authorization = `Bearer ${this.jwt()}`
    if (options.body) headers["Content-Type"] = "application/json"
    const response = await this.fetch(`${API}${path}`, { method, headers, body: options.body ? JSON.stringify(options.body) : undefined })
    const known = options.errors?.[response.status]
    if (known) throw new Error(known)
    if (!response.ok) {
      const body = (await response.text()).slice(0, 300)
      throw new Error(`github: GitHub App ${this.appId}: ${method} ${path} returned ${response.status}: ${body}`)
    }

    return (await response.json()) as T
  }
}
