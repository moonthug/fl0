import { existsSync } from "node:fs"
import { join } from "node:path"
import { renderTemplate, templateRefs } from "@fl0/graph"
import { execa } from "execa"
import type { Closed, OpenRequest, Workspace, Workspaces } from "../workspaces.ts"

export interface GitWorktreesOptions {
  // The main checkout; runs never change its files or its checked-out branch.
  repo: string
  // The folder each run's worktree is made in, outside the main checkout so its tools don't see them.
  root: string
  // What a new branch starts from.
  base?: string
  // Installs dependencies in a new worktree; detected from its lockfile when left out, skipped when false.
  install?: string[] | false
}

// Gives each run a git worktree of the repo on a branch named from its trigger.
export class GitWorktrees implements Workspaces {
  constructor(private readonly options: GitWorktreesOptions) {}

  async open({ runId, flow, trigger }: OpenRequest): Promise<Workspace> {
    if (flow.workspace.type !== "worktree") throw new Error(`${flow.id} does not ask for a worktree`)

    const { repo, root, base = "HEAD" } = this.options
    const branch = await branchName(repo, flow.workspace.branch, { trigger, run: { id: runId } })
    const path = join(root, `${branch.replaceAll("/", "-")}-${runId.slice(0, 8)}`)
    const existed = (await git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], false)).exitCode === 0

    // A branch with commits carries on from earlier runs; an empty one moves to the current base. Git refuses either while another run has it.
    const carryOn = existed && (await ownCommits(repo, branch, base)) > 0
    await git(repo, carryOn ? ["worktree", "add", path, branch] : ["worktree", "add", existed ? "-B" : "-b", branch, path, base])

    try {
      await this.install(path)
    } catch (err) {
      await git(repo, ["worktree", "remove", "--force", path])
      if (!existed) await git(repo, ["branch", "-D", branch])
      throw err
    }

    return { type: "worktree", path, branch, base: (await git(path, ["rev-parse", "HEAD"])).stdout }
  }

  // Removes the worktree only when nothing in it would be lost: no uncommitted changes and every new commit pushed.
  async close(workspace: Workspace): Promise<Closed> {
    if (workspace.type !== "worktree") throw new Error(`${workspace.path} is not a worktree`)

    const { path, branch, base } = workspace
    if (!existsSync(path)) return { removed: true }

    const changes = (await git(path, ["status", "--porcelain"])).stdout
    if (changes) return { removed: false, reason: `uncommitted changes in ${path}` }

    const unpushed = Number((await git(path, ["rev-list", "--count", branch, "--not", base, "--remotes"])).stdout)
    if (unpushed > 0) return { removed: false, reason: `${unpushed} commit(s) on ${branch} not pushed; kept ${path}` }

    // --force only for ignored files such as node_modules; the checks above found nothing else.
    await git(this.options.repo, ["worktree", "remove", "--force", path])

    return { removed: true }
  }

  private async install(path: string) {
    const cmd = this.options.install ?? installCommand(path)
    if (!cmd) return

    const [file, ...args] = cmd
    const result = await execa(file!, args, { cwd: path, all: true, reject: false })
    if (result.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed in ${path}: ${(result.all ?? "").slice(-2000)}`)
  }
}

// The install command for the lockfile the worktree has, if any.
export function installCommand(path: string): string[] | undefined {
  if (existsSync(join(path, "pnpm-lock.yaml"))) return ["pnpm", "install", "--frozen-lockfile", "--prefer-offline"]
  if (existsSync(join(path, "package-lock.json"))) return ["npm", "ci"]
  if (existsSync(join(path, "yarn.lock"))) return ["yarn", "install", "--frozen-lockfile"]

  return undefined
}

// Turns a rendered branch template such as "fl0/FL0-14" into a valid branch name: "fl0/fl0-14".
export function slugBranch(raw: string): string {
  return raw
    .toLowerCase()
    .split("/")
    .map(part => part.replace(/[^a-z0-9._-]+/g, "-").replace(/\.{2,}/g, ".").replace(/^[-.]+|[-.]+$/g, "").replace(/\.lock$/, ""))
    .filter(Boolean)
    .join("/")
}

// Every reference must have a value, so a run missing its ticket key doesn't share a branch such as "fl0".
async function branchName(repo: string, template: string, data: Record<string, unknown>): Promise<string> {
  const empty = templateRefs(template).filter(ref => !renderTemplate(`{{${ref}}}`, data))
  if (empty.length) throw new Error(`branch template "${template}" has no value for ${empty.map(r => `{{${r}}}`).join(", ")}`)

  const raw = renderTemplate(template, data)
  const branch = slugBranch(raw)
  if (!branch) throw new Error(`branch template rendered "${raw}", which names no branch`)

  const check = await git(repo, ["check-ref-format", "--branch", branch], false)
  if (check.exitCode !== 0) throw new Error(`"${branch}" is not a valid branch name`)

  return branch
}

// Commits on the branch, local or pushed under the same name to any remote, that base doesn't have.
async function ownCommits(repo: string, branch: string, base: string): Promise<number> {
  const remote = (await git(repo, ["for-each-ref", "--format=%(refname)", `refs/remotes/*/${branch}`])).stdout.split("\n").filter(Boolean)

  return Number((await git(repo, ["rev-list", "--count", branch, ...remote, "--not", base])).stdout)
}

async function git(cwd: string, args: string[], reject = true) {
  const result = await execa("git", args, { cwd, reject: false })
  if (reject && result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`)

  return { exitCode: result.exitCode ?? 1, stdout: result.stdout.trim() }
}
