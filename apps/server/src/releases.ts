import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"

export interface ReleasesOptions {
  // Where releases, the pinned link and the launcher live: ~/.fl0 unless FL0_HOME says otherwise.
  home: string
  // The fl0 repo releases are tagged in and cloned from; pinned runs work on it.
  repo: string
  // Run in a fresh release checkout before it is pinned; a release that fails them is removed.
  checks?: string[][]
}

const TAG = /^v\d+\.\d+(\.\d+)?$/
const DEFAULT_CHECKS = [["pnpm", "install", "--frozen-lockfile"], ["pnpm", "typecheck"], ["pnpm", "test"]]

// Tagged fl0 builds, each in its own checkout, so a dogfood run never executes the tree it edits (ADR 0001).
export class Releases {
  constructor(private readonly options: ReleasesOptions) {}

  get dir() {
    return join(this.options.home, "releases")
  }

  get launcher() {
    return join(this.options.home, "bin", "fl0")
  }

  private get current() {
    return join(this.options.home, "current")
  }

  // The tag of the pinned release, if one is installed.
  pinned(): string | undefined {
    return existsSync(this.current) ? basename(readlinkSync(this.current)) : undefined
  }

  // Tags HEAD of the repo unless the tag exists, then installs and pins that tag.
  release(tag: string): { tagged: boolean; dir: string } {
    const tagged = this.tag(tag)

    return { tagged, dir: this.install(tag) }
  }

  // Tags locally only; pushing the tag is left to a person.
  tag(tag: string): boolean {
    if (!TAG.test(tag)) throw new Error(`"${tag}" is not a release tag such as v0.1 or v0.1.2`)

    const { repo } = this.options
    if (git(repo, "tag", "--list", tag)) return false
    if (git(repo, "status", "--porcelain")) throw new Error(`${repo} has uncommitted changes; commit them before tagging ${tag}`)

    git(repo, "tag", "--annotate", "--message", `fl0 ${tag}`, tag)

    return true
  }

  install(tag: string): string {
    const dir = join(this.dir, tag)

    if (!existsSync(dir)) {
      mkdirSync(this.dir, { recursive: true })
      git(this.dir, "clone", "--quiet", "--branch", tag, this.options.repo, dir)

      try {
        for (const [file, ...args] of this.options.checks ?? DEFAULT_CHECKS) run(dir, file!, args)
      } catch (err) {
        rmSync(dir, { recursive: true, force: true })
        throw new Error(`release ${tag} failed its checks and was removed: ${(err as Error).message}`)
      }
    }

    this.pin(tag)

    return dir
  }

  // Swaps the pinned link in one rename, so a run starting meanwhile sees the old release or the new one.
  private pin(tag: string) {
    const next = `${this.current}.${process.pid}`
    rmSync(next, { force: true })
    symlinkSync(join("releases", tag), next)
    renameSync(next, this.current)

    mkdirSync(join(this.options.home, "bin"), { recursive: true })
    writeFileSync(this.launcher, launcherScript(this.options.home, this.options.repo))
    chmodSync(this.launcher, 0o755)
  }
}

// Runs the pinned release; the work repo, event log and worktrees default to the shared ones.
export function launcherScript(home: string, repo: string): string {
  return `#!/bin/sh
# Runs the pinned fl0 release (ADR 0001). Written by \`pnpm fl0 release\`; reinstalling rewrites it.
[ -n "$FL0_HOME" ] || FL0_HOME=${quote(home)}
[ -n "$FL0_REPO" ] || FL0_REPO=${quote(repo)}
[ -n "$FL0_DB" ] || FL0_DB=${quote(join(home, "fl0.db"))}
[ -n "$INIT_CWD" ] || INIT_CWD="$PWD"
export FL0_HOME FL0_REPO FL0_DB INIT_CWD
exec pnpm --silent --dir ${quote(join(home, "current"))} fl0 "$@"
`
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
