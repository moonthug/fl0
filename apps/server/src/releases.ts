import { execFileSync } from "node:child_process"
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { basename, delimiter, dirname, join, resolve } from "node:path"

export interface ReleasesOptions {
  // Where releases, the pinned link and the launcher live: ~/.fl0 unless FL0_HOME says otherwise.
  home: string
  // The fl0 repo the launcher hands `fl0 release`; its GitHub remote says where releases come from.
  repo: string
  // Where releases are downloaded from: the repo's GitHub Releases unless a test says otherwise.
  source?: ReleaseSource
  // Run in an unpacked release before it is pinned; by default only what is per machine, pnpm install.
  install?: string[][]
  // Absolute paths of the pnpm, node and gh the release was installed with; the launcher runs them without the caller's PATH.
  pnpm: string
  node: string
  gh: string
}

export type ToolPaths = Pick<ReleasesOptions, "pnpm" | "node" | "gh">

// What CI puts in a release beside the code: the commit it was built from, so an install can tell it got the right one, and the repo,
// so a release can tell where newer ones come from; one made before it was kept has none.
export type ReleaseManifest = { tag: string; sha: string; repo?: string }

// Where CI-built releases are found: GitHub Releases, or a fake in tests.
export interface ReleaseSource {
  // The tag of the newest release.
  latest(): Promise<string>
  // The commit a release tag points at.
  commit(tag: string): Promise<string>
  // Whether the ci check passed on that commit.
  ciPassed(sha: string): Promise<boolean>
  // Writes the release's build archive to file.
  download(tag: string, file: string): Promise<void>
}

const TAG = /^v\d+\.\d+(\.\d+)?$/

// The build archive the release workflow attaches; .github/workflows/release.yml names it the same way.
export const assetName = (tag: string) => `fl0-${tag}.tar.gz`
export const MANIFEST = "release.json"

// Releases CI built and checked, each in its own folder, so a dogfood run never executes the tree it edits (ADR 0001, ADR 0019).
export class Releases {
  constructor(private readonly options: ReleasesOptions) {}

  get dir() {
    return join(this.options.home, "releases")
  }

  get launcher() {
    return launcherPath(this.options.home)
  }

  get pnpm() {
    return this.options.pnpm
  }

  get node() {
    return this.options.node
  }

  get gh() {
    return this.options.gh
  }

  private get current() {
    return join(this.options.home, "current")
  }

  private get source(): ReleaseSource {
    return this.options.source ?? GitHubReleases.forRepo(this.options.repo)
  }

  // The tag of the pinned release, if one is installed.
  pinned(): string | undefined {
    return existsSync(this.current) ? basename(readlinkSync(this.current)) : undefined
  }

  // Installs the release, the newest unless a tag is named, and pins it. An installed one is only re-pinned, so a rollback works offline.
  async release(tag?: string): Promise<{ tag: string; dir: string; downloaded: boolean }> {
    if (tag !== undefined) assertTag(tag)
    const wanted = tag ?? assertTag(await this.source.latest())

    const dir = join(this.dir, wanted)
    const downloaded = !isInstalled(dir)
    if (downloaded) await this.download(wanted, dir)
    this.pin(wanted)

    return { tag: wanted, dir, downloaded }
  }

  // Unpacks and installs in place, since pnpm writes absolute paths; a failed install is removed, never left to be pinned.
  private async download(tag: string, dir: string) {
    const sha = await this.source.commit(tag)
    if (!(await this.source.ciPassed(sha))) throw new Error(`release ${tag} (${sha.slice(0, 7)}) has no passing ci check, so it isn't installed`)

    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, INSTALLING), "")

    try {
      const archive = join(dir, assetName(tag))
      await this.source.download(tag, archive)
      run(dir, "tar", ["-xzf", archive])
      rmSync(archive)

      const manifest = readManifest(dir)
      if (manifest?.sha !== sha) throw new Error(`the build attached to ${tag} is of ${manifest?.sha ?? "an unknown commit"}, not ${sha}`)

      // Native modules such as better-sqlite3 are built for this machine, so only the install runs here: CI did typecheck, test and build.
      const install = this.options.install ?? [[this.options.pnpm, "install", "--frozen-lockfile"]]
      for (const [file, ...args] of install) run(dir, file!, args)

      rmSync(join(dir, INSTALLING))
    } catch (err) {
      rmSync(dir, { recursive: true, force: true })
      throw new Error(`release ${tag} was not installed: ${(err as Error).message}`)
    }
  }

  // Swaps the pinned link in one rename, so a run starting meanwhile sees the old release or the new one.
  private pin(tag: string) {
    const next = `${this.current}.${process.pid}`
    rmSync(next, { force: true })
    symlinkSync(join("releases", tag), next)
    renameSync(next, this.current)

    mkdirSync(join(this.options.home, "bin"), { recursive: true })
    writeFileSync(this.launcher, launcherScript(this.options.home, this.options.repo, this.options))
    chmodSync(this.launcher, 0o755)
  }
}

// Present while a release is unpacked and installed; a folder that still has it was cut short, and is installed again.
const INSTALLING = ".installing"

// Folders made by an older, local-build fl0 have no marker either, so they count as installed and re-pin offline.
const isInstalled = (dir: string) => existsSync(dir) && !existsSync(join(dir, INSTALLING))

function assertTag(tag: string): string {
  if (!TAG.test(tag)) throw new Error(`"${tag}" is not a release tag such as v0.1 or v0.1.2`)

  return tag
}

// A public repo's Releases and checks, read without a login: fl0 acts on GitHub only as its App (ADR 0004), and reading isn't acting.
export class GitHubReleases implements ReleaseSource {
  constructor(
    readonly slug: string,
    private readonly api = "https://api.github.com",
  ) {}

  // FL0_RELEASE_REPO (owner/name), or the GitHub remote the repo was cloned from.
  static forRepo(repo: string, env: NodeJS.ProcessEnv = process.env): GitHubReleases {
    if (env.FL0_RELEASE_REPO) return new GitHubReleases(env.FL0_RELEASE_REPO)

    const remote = (() => {
      try {
        return git(repo, "remote", "get-url", "origin")
      } catch {
        return ""
      }
    })()
    const slug = githubSlug(remote)
    if (!slug) throw new Error(`can't tell which GitHub repo releases come from: ${repo} has no GitHub origin; set FL0_RELEASE_REPO to owner/name`)

    return new GitHubReleases(slug)
  }

  // For the fl0 in `dir`: an installed release has no git remote, so its manifest says.
  static forInstall(dir: string, env: NodeJS.ProcessEnv = process.env): GitHubReleases {
    const repo = env.FL0_RELEASE_REPO || readManifest(dir)?.repo

    return repo ? new GitHubReleases(repo) : GitHubReleases.forRepo(dir, env)
  }

  // Where a person reads what a release changed.
  page(tag: string): string {
    return `https://github.com/${this.slug}/releases/tag/${tag}`
  }

  async latest(): Promise<string> {
    return (await this.get<{ tag_name: string }>("releases/latest", `${this.slug} has no release on GitHub yet`)).tag_name
  }

  async commit(tag: string): Promise<string> {
    return (await this.get<{ sha: string }>(`commits/${encodeURIComponent(tag)}`, `${this.slug} has no tag ${tag} on GitHub`)).sha
  }

  // The newest ci check on the commit decides, so a re-run that passed counts and one that failed after it doesn't.
  async ciPassed(sha: string): Promise<boolean> {
    const { check_runs: runs } = await this.get<{ check_runs: { conclusion: string | null; started_at: string }[] }>(`commits/${sha}/check-runs?check_name=ci`)
    const newest = [...runs].sort((a, b) => b.started_at.localeCompare(a.started_at))[0]

    return newest?.conclusion === "success"
  }

  async download(tag: string, file: string): Promise<void> {
    const { assets } = await this.get<{ assets: { name: string; browser_download_url: string }[] }>(`releases/tags/${encodeURIComponent(tag)}`, `${this.slug} has no release ${tag} on GitHub`)
    const asset = assets.find(a => a.name === assetName(tag))
    if (!asset) throw new Error(`release ${tag} has no ${assetName(tag)} attached`)

    const res = await fetch(asset.browser_download_url, { headers: { "User-Agent": "fl0" } })
    if (!res.ok) throw new Error(`downloading ${asset.name} failed: ${res.status} ${res.statusText}`)
    writeFileSync(file, Buffer.from(await res.arrayBuffer()))
  }

  // GitHub answers 404, or 422 for a ref it can't resolve, when the thing asked for isn't there.
  private async get<T>(path: string, missing?: string): Promise<T> {
    const res = await fetch(`${this.api}/repos/${this.slug}/${path}`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "fl0" }, signal: AbortSignal.timeout(10_000) })
    if (missing && (res.status === 404 || res.status === 422)) throw new Error(missing)
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${this.slug} ${path.split("?")[0]}`)

    return (await res.json()) as T
  }
}

// owner/name from an https or ssh GitHub remote.
export function githubSlug(remote: string): string | undefined {
  return /github\.com[:/]([^/\s]+\/[^/\s]+?)(\.git)?\/?$/.exec(remote.trim())?.[1]
}

export function readManifest(dir: string): ReleaseManifest | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as ReleaseManifest
  } catch {
    return undefined
  }
}

export const launcherPath = (home: string) => join(home, "bin", "fl0")

// Runs the pinned release on the folder it is started in: the nearest one up with a fl0.yaml or a .fl0/server.json.
export function launcherScript(home: string, repo: string, { pnpm, node, gh }: ToolPaths): string {
  return `#!/bin/sh
# Runs the pinned fl0 release (ADR 0001). Written by \`pnpm fl0 release\`; reinstalling rewrites it.
[ -n "$FL0_HOME" ] || FL0_HOME=${quote(home)}
# Only finds the folder this fl0 is local to and hands it over; the folder keeps its own database (ADR 0015).
if [ "$1" = release ]; then
  # Releases come from the GitHub repo of the fl0 repo this was installed from.
  [ -n "$FL0_REPO" ] || FL0_REPO=${quote(repo)}
elif [ -z "$FL0_REPO" ]; then
  # The nearest folder up with a fl0.yaml, which then says the rest itself, or a .fl0/server.json; a git top ends the search.
  at=$(pwd -P)
  while :; do
    [ -f "$at/fl0.yaml" ] && break
    if [ -f "$at/.fl0/server.json" ] || [ -e "$at/.git" ]; then
      FL0_REPO="$at"
      break
    fi
    if [ "$at" = / ]; then
      FL0_REPO=$(pwd -P)
      break
    fi
    at=$(/usr/bin/dirname "$at")
  done
fi
[ -z "$FL0_REPO" ] || export FL0_REPO
FL0_CWD="$PWD"
export FL0_HOME FL0_CWD
# A pnpm script and tsx find node, and the GitHub Adapter gh, through PATH; /usr/bin:/bin keeps git and sh under \`env -i\`.
PATH=${quote(dirname(node))}:${quote(dirname(pnpm))}:${quote(dirname(gh))}:"\${PATH:-/usr/bin:/bin}"
export PATH
# Claude Code finds its login through USER and LOGNAME, which \`env -i\` drops.
[ -n "$USER" ] || USER=$(/usr/bin/id -un)
[ -n "$LOGNAME" ] || LOGNAME="$USER"
export USER LOGNAME
# FL0_GITHUB_ACCOUNT and the GitHub App's FL0_GITHUB_APP_* reach fl0 through the inherited env, so nothing here may unset them.
exec ${quote(pnpm)} --silent --dir ${quote(join(home, "current"))} fl0 "$@"
`
}

// This node, and the first executable pnpm and gh on PATH; npm_execpath can name a pnpm.cjs that isn't executable.
export function toolPaths(env: NodeJS.ProcessEnv = process.env): ToolPaths {
  return { pnpm: firstExecutable("pnpm", env), node: process.execPath, gh: firstExecutable("gh", env) }
}

function firstExecutable(name: string, env: NodeJS.ProcessEnv): string {
  for (const folder of (env.PATH === undefined ? [] : env.PATH.split(delimiter))) {
    const file = resolve(folder, name)
    try {
      accessSync(file, constants.X_OK)
      return file
    } catch {}
  }

  throw new Error(`no executable ${name} on PATH; a release records the ${name} its launcher runs, so put ${name} on PATH and try again`)
}

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

function git(cwd: string, ...args: string[]): string {
  return run(cwd, "git", args)
}

function run(cwd: string, file: string, args: string[]): string {
  try {
    return execFileSync(file, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
  } catch (err) {
    const { stdout = "", stderr = "" } = err as { stdout?: string; stderr?: string }
    throw new Error(`${file} ${args.join(" ")} failed: ${`${stdout}${stderr}`.trim().slice(-2000)}`)
  }
}
