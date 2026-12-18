import { execFileSync } from "node:child_process"
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { basename, delimiter, dirname, join, resolve } from "node:path"

export interface ReleasesOptions {
  // Where releases, the pinned link and the launcher live: ~/.fl0 unless FL0_HOME says otherwise.
  home: string
  // The fl0 repo releases are tagged in and cloned from; pinned runs work on it.
  repo: string
  // Run in a fresh release checkout before it is pinned; a release that fails them is removed.
  checks?: string[][]
  // Absolute paths of the pnpm, node and gh the release was cut with; the launcher runs them without the caller's PATH.
  pnpm: string
  node: string
  gh: string
}

export type ToolPaths = Pick<ReleasesOptions, "pnpm" | "node" | "gh">

const TAG = /^v\d+\.\d+(\.\d+)?$/
const DEFAULT_CHECKS = [["install", "--frozen-lockfile"], ["typecheck"], ["test"]]

// Tagged fl0 builds, each in its own checkout, so a dogfood run never executes the tree it edits (ADR 0001).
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
        // The default checks use the recorded pnpm, so the pnpm that checked a release is the one that runs it.
        const checks = this.options.checks ?? DEFAULT_CHECKS.map(args => [this.options.pnpm, ...args])
        for (const [file, ...args] of checks) run(dir, file!, args)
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
    writeFileSync(this.launcher, launcherScript(this.options.home, this.options.repo, this.options))
    chmodSync(this.launcher, 0o755)
  }
}

export const launcherPath = (home: string) => join(home, "bin", "fl0")

// Runs the pinned release. In a folder with a fl0.yaml, or below one, fl0 reads where things are from it. In a folder
// `fl0 up` has set up, or below one, it works on that folder with its own .fl0;
// anywhere else the work repo, event log and worktrees are the shared ones.
export function launcherScript(home: string, repo: string, { pnpm, node, gh }: ToolPaths): string {
  return `#!/bin/sh
# Runs the pinned fl0 release (ADR 0001). Written by \`pnpm fl0 release\`; reinstalling rewrites it.
[ -n "$FL0_HOME" ] || FL0_HOME=${quote(home)}
# The nearest folder up from here with a .fl0/server.json. The shared repo keeps the shared database, which its watcher
# uses, and a release is always cut from the shared repo.
# A folder with a fl0.yaml says where its things are itself, so nothing here is set for it.
configured=
if [ -z "$FL0_REPO$FL0_DB" ] && [ "$1" != release ]; then
  at=$(pwd -P)
  while [ "$at" != / ]; do
    if [ -f "$at/fl0.yaml" ]; then
      configured=1
      break
    fi
    [ "$at" -ef ${quote(repo)} ] && break
    if [ -f "$at/.fl0/server.json" ]; then
      FL0_REPO="$at"
      FL0_DB="$at/.fl0/fl0.db"
      FL0_FLOWS="$at/.fl0/flows"
      FL0_WORKTREES="$at/.fl0/worktrees"
      export FL0_FLOWS FL0_WORKTREES
      break
    fi
    at=$(/usr/bin/dirname "$at")
  done
fi
if [ -z "$configured" ]; then
  [ -n "$FL0_REPO" ] || FL0_REPO=${quote(repo)}
  [ -n "$FL0_DB" ] || FL0_DB=${quote(join(home, "fl0.db"))}
  export FL0_REPO FL0_DB
fi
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
