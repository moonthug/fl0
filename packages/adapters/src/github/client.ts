import { execa } from "execa"
import { execaGh, type Gh, GH_MISSING, GhError, ghMissing, repoFromRemote } from "./gh.ts"

export interface GithubOptions {
  // owner/repo; else FL0_GITHUB_REPO, else read from the cwd's origin remote.
  repo?: string
  // A gh account to act as when it isn't gh's active one; else FL0_GITHUB_ACCOUNT.
  account?: string
  gh?: Gh
  // Where the origin remote is read from when no repo is given.
  cwd?: string
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  onError?: (err: Error) => void
}

export class GithubClient {
  private readonly gh: Gh
  private env: Record<string, string> = {}
  private defaultRepo?: string
  private connecting?: Promise<void>

  constructor(private readonly options: GithubOptions) {
    this.gh = options.gh ?? execaGh
  }

  connect(): Promise<void> {
    this.connecting ??= this.resolve().catch(err => {
      this.connecting = undefined
      throw err
    })

    return this.connecting
  }

  async repo(override?: string): Promise<string> {
    if (override) return override
    await this.connect()
    const repo = this.defaultRepo
    if (!repo) throw new Error("github: no repo; set FL0_GITHUB_REPO or pass repo")

    return repo
  }

  async run(args: string[]): Promise<string> {
    await this.connect()
    const result = await this.gh(args, this.env)
    if (result.exitCode !== 0) throw new GhError(args, result)

    return result.stdout
  }

  async json<T>(args: string[]): Promise<T> {
    return JSON.parse(await this.run(args)) as T
  }

  // Like run, but hands back a failed result instead of throwing, for commands whose exit code carries meaning.
  async raw(args: string[]) {
    await this.connect()

    return this.gh(args, this.env)
  }

  private async resolve() {
    const account = this.options.account ?? process.env.FL0_GITHUB_ACCOUNT
    if (account) {
      // The token goes only into the env of gh's own child processes, so the active gh account is left alone.
      const token = await this.gh(["auth", "token", "--hostname", "github.com", "--user", account])
      if (ghMissing(token)) throw new Error(GH_MISSING)
      if (token.exitCode !== 0) throw new Error(`github: gh has no login for account ${account}`)
      this.env = { GH_TOKEN: token.stdout.trim() }
    }

    this.defaultRepo = this.options.repo ?? process.env.FL0_GITHUB_REPO ?? (await this.originRepo())
    if (!this.defaultRepo) throw new Error("github: no repo; set FL0_GITHUB_REPO or pass repo")

    const check = await this.gh(["repo", "view", this.defaultRepo ?? "", "--json", "nameWithOwner"], this.env)
    if (check.exitCode !== 0) throw new GhError(["repo", "view"], check)
  }

  private async originRepo(): Promise<string | undefined> {
    const remote = await execa("git", ["remote", "get-url", "origin"], { cwd: this.options.cwd, reject: false })

    return remote.exitCode === 0 ? repoFromRemote(remote.stdout) : undefined
  }
}
