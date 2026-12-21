import { execa } from "execa"
import { GithubApp, type Identity } from "./app.ts"
import { execaGh, type Gh, GH_MISSING, GhError, ghMissing, repoFromRemote } from "./gh.ts"
import { pushEnv } from "./ops.ts"
import { githubSettings, type GithubSettings } from "./settings.ts"
import { type Env, resolveSettings } from "../settings.ts"

export interface GithubOptions {
  // `adapters.github` from fl0.yaml; each FL0_GITHUB_* variable that is set wins over it.
  settings?: GithubSettings
  // Where FL0_GITHUB_* is read from, process.env unless a test or the config loader passes its own.
  env?: Env
  // owner/repo; else FL0_GITHUB_REPO, else read from the cwd's origin remote.
  repo?: string
  // A gh account to act as when it isn't gh's active one; else FL0_GITHUB_ACCOUNT.
  account?: string
  // fl0's GitHub App, which wins over an account; else built from FL0_GITHUB_APP_*, and null turns it off.
  app?: GithubApp | null
  // Reaches the GitHub API for the App; tests stub it.
  fetch?: typeof fetch
  gh?: Gh
  git?: Git
  // Where push sends git, https://github.com unless a test points it at a local server.
  gitBase?: string
  // How push gets commits to GitHub: "github" has GitHub make and sign them through the API; else FL0_GITHUB_SIGN_COMMITS, else "off".
  signCommits?: SignCommits
  // Where the origin remote is read from when no repo is given.
  cwd?: string
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  onError?: (err: Error) => void
}

const NO_REPO = "github: no repo; set adapters.github.repo in fl0.yaml or FL0_GITHUB_REPO, or run fl0 in a folder whose origin is on GitHub"

export type SignCommits = "off" | "github"
const SIGN_MODES: readonly string[] = ["off", "github"]

// One call of git. Tests pass a recorder in its place; base64 keeps a binary blob's bytes intact.
export type Git = (args: string[], env: Record<string, string>, opts?: { encoding?: "base64" }) => Promise<{ exitCode: number; stdout: string; stderr: string }>

export const execaGit: Git = async (args, env, opts) => {
  const result = await execa("git", args, { reject: false, env, ...(opts?.encoding && { encoding: opts.encoding }) })

  return { exitCode: result.exitCode ?? 1, stdout: result.stdout, stderr: result.stderr }
}

export class GithubClient {
  private readonly gh: Gh
  readonly git: Git
  private app?: GithubApp
  private env: Record<string, string> = {}
  private defaultRepo?: string
  private connecting?: Promise<void>

  constructor(private readonly options: GithubOptions) {
    this.gh = options.gh ?? execaGh
    this.git = options.git ?? execaGit
  }

  // Read when asked, so it is right before connect() too; never needs a signing key on this machine, only the App's token.
  get signCommits(): SignCommits {
    const sign = this.options.signCommits ?? (this.vars().FL0_GITHUB_SIGN_COMMITS || "off")
    if (!SIGN_MODES.includes(sign)) throw new Error(`github: FL0_GITHUB_SIGN_COMMITS is ${sign}; use off or github`)

    return sign as SignCommits
  }

  // The settings as FL0_GITHUB_* variables, read when asked so a changed environment is seen.
  vars(): Record<string, string> {
    return resolveSettings(githubSettings, this.options.settings, this.options.env ?? process.env).env
  }

  get gitBase(): string {
    return this.options.gitBase ?? "https://github.com"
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
    if (!repo) throw new Error(NO_REPO)

    return repo
  }

  async run(args: string[], signal?: AbortSignal): Promise<string> {
    const result = await this.raw(args, signal)
    if (result.exitCode !== 0) throw new GhError(args, result)

    return result.stdout
  }

  async json<T>(args: string[], signal?: AbortSignal): Promise<T> {
    return JSON.parse(await this.run(args, signal)) as T
  }

  // Like run, but hands back a failed result instead of throwing, for commands whose exit code carries meaning.
  async raw(args: string[], signal?: AbortSignal) {
    await this.connect()
    const env = await this.ghEnv(args)

    return signal ? this.gh(args, env, { signal }) : this.gh(args, env)
  }

  // The App's bot user, which commits and pushes; a person's gh login has no identity fl0 may commit as.
  async identity(what = "identity"): Promise<Identity & { author: string }> {
    const app = await this.requireApp(what)
    const identity = await app.identity()

    return { ...identity, author: `${identity.name} <${identity.email}>` }
  }

  // Undefined when no App is set up, so a Run can go on as git config says; a lookup that fails still throws.
  async appIdentity(): Promise<(Identity & { author: string }) | undefined> {
    await this.connect()

    return this.app ? this.identity() : undefined
  }

  // The token and identity a push acts with; only the App has a token fl0 may hand to git.
  async gitAuth(repo: string): Promise<{ token: string; identity: Identity & { author: string } }> {
    const app = await this.requireApp("push")
    const [token, identity] = await Promise.all([app.token(repo), this.identity("push")])

    return { token, identity }
  }

  // git's env for fetching remoteUrl: as the App over https when it's a GitHub repo the App can reach, else unauthenticated; never a person's login.
  async fetchEnv(remoteUrl: string): Promise<Record<string, string>> {
    const repo = /github\.com[:/]/.test(remoteUrl) || remoteUrl.startsWith(`${this.gitBase}/`) ? repoFromRemote(remoteUrl) : undefined
    if (!repo) return pushEnv(remoteUrl)

    const url = `${this.gitBase}/${repo}.git`
    const aliases = remoteUrl === url ? [] : [remoteUrl]
    await this.connect()
    // Without the App a public repo still fetches; a private one fails the fetch, and the run says so.
    if (!this.app) return pushEnv(url, undefined, aliases)

    // An App that is set up but can't get a token throws, so the run reports that cause, not git's auth failure.
    const token = await this.app.token(repo)

    return pushEnv(url, Buffer.from(`x-access-token:${token}`).toString("base64"), aliases)
  }

  private async requireApp(what: string): Promise<GithubApp> {
    await this.connect()
    if (!this.app) throw new Error(`github: ${what} needs the GitHub App; set FL0_GITHUB_APP_ID and FL0_GITHUB_APP_KEY`)

    return this.app
  }

  // App tokens expire within the hour and belong to one installation, so each gh call asks for one for its own repo; the App's cache keeps that cheap.
  private async ghEnv(args: string[]): Promise<Record<string, string>> {
    return this.app ? { GH_TOKEN: await this.app.token(repoOf(args) ?? this.defaultRepo!) } : this.env
  }

  private async resolve() {
    // An unknown mode fails connect, not only the first push.
    void this.signCommits
    const vars = this.vars()
    this.defaultRepo = this.options.repo ?? vars.FL0_GITHUB_REPO ?? (await this.originRepo())
    if (!this.defaultRepo) throw new Error(NO_REPO)

    this.app = this.options.app === undefined ? GithubApp.fromEnv(vars, { fetch: this.options.fetch }) : (this.options.app ?? undefined)
    const account = this.options.account ?? vars.FL0_GITHUB_ACCOUNT
    if (this.app) {
      this.env = { GH_TOKEN: await this.app.token(this.defaultRepo) }
    } else if (account) {
      // The token goes only into the env of gh's own child processes, so the active gh account is left alone.
      const token = await this.gh(["auth", "token", "--hostname", "github.com", "--user", account])
      if (ghMissing(token)) throw new Error(GH_MISSING)
      if (token.exitCode !== 0) throw new Error(`github: gh has no login for account ${account}`)
      this.env = { GH_TOKEN: token.stdout.trim() }
    }

    const check = await this.gh(["repo", "view", this.defaultRepo ?? "", "--json", "nameWithOwner"], this.env)
    if (check.exitCode !== 0) throw new GhError(["repo", "view"], check)
  }

  async originRepo(): Promise<string | undefined> {
    const remote = await execa("git", ["remote", "get-url", "origin"], { cwd: this.options.cwd, reject: false })

    return remote.exitCode === 0 ? repoFromRemote(remote.stdout) : undefined
  }
}

// The repo a gh call names, through --repo, `repo view owner/name` or an api path such as repos/owner/name/pulls.
export function repoOf(args: string[]): string | undefined {
  const flag = args.indexOf("--repo")
  if (flag >= 0 && args[flag + 1]) return args[flag + 1]
  if (args[0] === "repo" && args[1] === "view" && args[2] && !args[2].startsWith("-")) return args[2]

  return args.map(a => /^\/?repos\/([\w.-]+\/[\w.-]+)(?:[/?]|$)/.exec(a)?.[1]).find(Boolean)
}
