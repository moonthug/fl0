import { copyFileSync, existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { renderTemplate, templateRefs } from "@fl0/graph"
import { execa } from "execa"
import { identityEnv } from "../git-env.ts"
import type { Closed, OpenRequest, Workspace, Workspaces } from "../workspaces.ts"

export interface GitWorktreesOptions {
  // The main checkout; runs never change its files or its checked-out branch.
  repo: string
  // The folder each run's worktree is made in, outside the main checkout so its tools don't see them.
  root: string
  // The remote a run's branch starts from; "origin" when left out.
  remote?: string
  // The remote's branch a run starts from; the remote's default branch when left out.
  baseBranch?: string
  // The auth git fetches with, given the remote's URL: the App's, never a person's (ADR 0004). Without it the fetch is unauthenticated.
  fetchEnv?: (remoteUrl: string) => Promise<Record<string, string>>
  // Who the run's commits are by: the App's name and email, never the machine's git config (ADR 0004). Without it git config decides.
  identity?: () => Promise<{ name: string; email: string } | undefined>
  // Installs dependencies in a new worktree; detected from its lockfile when left out, skipped when false.
  install?: string[] | false
  // How long asking the remote may take, 30 s when left out: a stalled remote would otherwise hold up this run and every run queued behind it.
  fetchTimeoutMs?: number
}

// The lock reason close() leaves on a worktree it is removing, so a removal cut short is finished, never taken for kept work.
export const REMOVING = "fl0: removing"

// Gives each run a git worktree of the repo on a branch named from its trigger.
export class GitWorktrees implements Workspaces {
  // Runs started together share one fetch at a time, so they don't race to update the same remote-tracking ref.
  private fetching: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: GitWorktreesOptions) {}

  async open({ runId, flow, trigger }: OpenRequest): Promise<Workspace> {
    if (flow.workspace.type !== "worktree") throw new Error(`${flow.id} does not ask for a worktree`)

    const { repo, root } = this.options
    const branch = await branchName(repo, flow.workspace.branch, { trigger, run: { id: runId } })
    // A per-Run base, such as a blocker's branch, is taken as the remote names it; empty falls back to the default.
    const stackedOn = flow.workspace.base ? renderTemplate(flow.workspace.base, { trigger, run: { id: runId } }).trim() : ""
    const fetched = this.fetching.then(() => this.fetchBase(branch, stackedOn || undefined))
    this.fetching = fetched.catch(() => undefined)
    const { ref: baseRef, commit: base, fetchError, pushed } = await fetched
    // An earlier run's kept worktree still holds the branch and its unsaved work, so this run carries on in it.
    const kept = await keptWorktree(repo, branch)
    const path = kept ?? join(root, `${branch.replaceAll("/", "-")}-${runId.slice(0, 8)}`)
    const existed = (await git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], false)).exitCode === 0
    // Asked before the worktree exists: no App answers undefined, but a lookup that fails stops the Run rather than build on a branch without main.
    const identity = this.options.identity && await this.options.identity().catch((err: unknown) => {
      throw new Error(`couldn't ask who ${branch}'s commits are by, so it can't be brought up to date: ${err instanceof Error ? err.message : String(err)}`)
    })

    // The branch as pushed wins when the local one has nothing it lacks: a PR's branch may have moved on GitHub, and a rework builds on it as it is there.
    const fromRemote = pushed !== undefined && (await count(repo, [pushed, "--not", base])) > 0 && (!existed || (await count(repo, [branch, "--not", pushed])) === 0)
    // A branch with commits carries on from earlier runs; an empty one moves to the current base. Git refuses either while another run has it.
    const carryOn = !fromRemote && existed && (await ownCommits(repo, branch, base)) > 0
    // The lock marks the worktree as a live run's, across restarts too; taking it fails if another run got there first.
    const add = ["worktree", "add", "--lock"]
    await git(repo, kept
      ? ["worktree", "lock", path]
      : fromRemote
        ? [...add, existed ? "-B" : "-b", branch, path, pushed]
        : carryOn ? [...add, path, branch] : [...add, existed ? "-B" : "-b", branch, path, base])

    // Without an App there is no one to merge as: the run still opens, and the push op refuses any commit that isn't the App's.
    let saved: Saved | undefined
    let dropped: string[] = []
    let droppedRef: string | undefined
    try {
      // Kept changes a failed put-back left under a ref aren't in the worktree, so no Run builds there until a person applies them.
      const left = kept ? (await git(path, ["for-each-ref", "--format=%(refname)", `refs/fl0/kept/${branch}/`])).stdout.split("\n").filter(Boolean) : []
      if (left.length) throw new Error(`the Run's kept changes in ${kept} are still saved only as ${left.join(", ")}, after git refused to put them back; apply each by hand (git diff <ref>^ <ref> | git apply --3way), then delete it (git update-ref -d <ref>)`)
      // Set aside before any merge, so the Run's changes go back as a diff over the new base, never as whole files over it (ADR 0021).
      if (kept && identity) ({ saved, dropped, droppedRef } = await setAside(path, branch, flow.policy?.protect ?? []))
      // The PR's head on GitHub joins commits only this machine has, or the push would be rejected after the build.
      if (identity && pushed) {
        const joined = await mergeBase(path, pushed, identity)
        if (joined === "conflicts") throw new Error(`${branch} has commits GitHub lacks that conflict with the pull request's head there (${pushed.slice(0, 7)}); merge the two by hand, or delete the local branch to start from GitHub's`)
        // A merge git refused, or one an earlier run left half done, leaves the head out all the same.
        if ((await git(path, ["merge-base", "--is-ancestor", pushed, "HEAD"], false)).exitCode !== 0) {
          throw new Error(`${branch} doesn't contain the pull request's head on GitHub (${pushed.slice(0, 7)}) and it couldn't be merged in${typeof joined === "object" ? `: ${joined.refused}` : ", with a merge already in progress"}; merge it by hand in ${path}`)
        }
      }
      // A merge, never a rebase, so the branch only moves forward and keeps its commits, authors and messages (ADR 0021).
      const based = identity && (kept || fromRemote || carryOn) ? await mergeBase(path, base, identity) : undefined
      if (typeof based === "object") throw new Error(refusedMerge(branch, baseRef, kept, based.refused))
      // Back before install, so dependencies the Run changed are installed; after a conflicting merge, only once it is left in progress.
      if (saved && based !== "conflicts") await putBack(path, saved, kept!).finally(() => { saved = undefined })
      await this.install(path)
      // A merge that conflicts starts again once dependencies are in, from files install could read, and waits for the run's agent to resolve it.
      if (based === "conflicts") {
        const left = await mergeBase(path, base, identity!, true)
        if (typeof left === "object") throw new Error(refusedMerge(branch, baseRef, kept, left.refused))
      }
      if (saved) await putBack(path, saved, kept!).finally(() => { saved = undefined })
    } catch (err) {
      // Work set aside and not yet back is put back where it can be, and otherwise stays under its ref.
      if (saved) await putBack(path, saved, kept!).catch(() => undefined)
      await git(repo, ["worktree", "unlock", path])
      // A kept worktree outlives a failed install: the work in it is why it was kept.
      if (!kept) await git(repo, ["worktree", "remove", "--force", path])
      if (!existed) await git(repo, ["branch", "-D", branch])
      throw err
    }

    const start = (await git(path, ["rev-parse", "HEAD"])).stdout

    return { type: "worktree", path, branch, base: start, baseRef, baseCommit: base, ...(fetchError && { fetchError }), ...(dropped.length && { dropped }), ...(droppedRef && { droppedRef }) }
  }

  // Fetches the base branch from the remote; on failure falls back to its last fetched commit, never to the checkout's HEAD.
  // Also fetches the run's own branch, whose commit is `pushed` when the remote has it.
  private async fetchBase(branch: string, stackedOn?: string): Promise<{ ref: string; commit: string; fetchError?: string; pushed?: string }> {
    const { repo, remote = "origin" } = this.options
    const url = (await git(repo, ["remote", "get-url", remote])).stdout
    // Without the auth it asked for, the fetch doesn't run at all; the run starts from the last fetched ref and says why.
    const auth = await (this.options.fetchEnv ?? (async (u: string) => anonymousEnv(u)))(url).then(
      env => ({ env }),
      (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }),
    )
    const env = "env" in auth ? { ...LOCKED_DOWN, ...auth.env, GIT_TERMINAL_PROMPT: "0" } : undefined

    const timeout = this.options.fetchTimeoutMs ?? 30_000
    const asked = stackedOn ? { name: stackedOn } : this.options.baseBranch ? { name: this.options.baseBranch } : await remoteDefault(repo, remote, timeout, env)
    const ref = `${remote}/${asked.name}`
    // A remote that stalled on ls-remote won't answer a fetch either; skipping it keeps the wait to one timeout.
    const fetch = !env
      ? { exitCode: 1, stderr: (auth as { error: string }).error }
      : asked.timedOut
        ? { exitCode: 1, stderr: `git ls-remote timed out after ${seconds(timeout)}` }
        : await git(repo, ["fetch", "--no-tags", "--quiet", remote, `+refs/heads/${asked.name}:refs/remotes/${ref}`], false, env, timeout)
    const fetchError = "timedOut" in fetch && fetch.timedOut ? `git fetch timed out after ${seconds(timeout)}` : fetch.stderr || `git fetch exited ${fetch.exitCode}`
    // A blocker's branch the remote no longer has (merged, or deleted) must not fall back to a stale copy: the PR would go against a dead branch.
    if (stackedOn && fetch.exitCode !== 0 && /couldn't find remote ref/i.test(fetch.stderr)) throw new Error(`the Run builds on ${ref}, but ${remote} has no branch ${stackedOn}`)
    const commit = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/remotes/${ref}^{commit}`], false)
    if (commit.exitCode !== 0) throw new Error(`couldn't fetch ${ref} and none was fetched before: ${fetch.exitCode !== 0 ? fetchError : "no such branch"}`)

    // Only a fresh fetch counts: a remote-tracking ref left from before may name a branch since deleted.
    const own = `refs/remotes/${remote}/${branch}`
    const pushed = env && fetch.exitCode === 0
      ? (await git(repo, ["fetch", "--no-tags", "--quiet", remote, `+refs/heads/${branch}:${own}`], false, env, timeout)).exitCode === 0
      : false
    const pushedCommit = pushed ? (await git(repo, ["rev-parse", "--verify", "--quiet", `${own}^{commit}`], false)).stdout : undefined

    return { ref, commit: commit.stdout, ...(fetch.exitCode !== 0 && { fetchError }), ...(pushedCommit && { pushed: pushedCommit }) }
  }

  // Removes the worktree only when nothing in it would be lost: no uncommitted changes and every new commit pushed.
  async close(workspace: Workspace): Promise<Closed> {
    if (workspace.type !== "worktree") throw new Error(`${workspace.path} is not a worktree`)

    const { path, branch, base } = workspace
    if (!existsSync(path)) return { removed: true }

    // The run is done with it either way; a worktree opened before runs took locks has none to release.
    await git(this.options.repo, ["worktree", "unlock", path], false)

    const changes = (await git(path, ["status", "--porcelain"])).stdout
    if (changes) return { removed: false, reason: `uncommitted changes in ${path}` }

    const unpushed = Number((await git(path, ["rev-list", "--count", branch, "--not", base, "--remotes"])).stdout)
    if (unpushed > 0) return { removed: false, reason: `${unpushed} commit(s) on ${branch} not pushed; kept ${path}` }

    // Marked before git deletes anything, so a removal cut short is finished by the next run rather than carried on in.
    await git(this.options.repo, ["worktree", "lock", "--reason", REMOVING, path])
    // --force for ignored files such as node_modules, the checks above found nothing else; given twice for the lock just taken.
    await git(this.options.repo, ["worktree", "remove", "--force", "--force", path])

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

// Commits on the branch, local or pushed under its name, that neither base nor another remote branch has: a PR branch it was cut from isn't its own work.
async function ownCommits(repo: string, branch: string, base: string): Promise<number> {
  const remote = (await git(repo, ["for-each-ref", "--format=%(refname)", `refs/remotes/*/${branch}`])).stdout.split("\n").filter(Boolean)

  return Number((await git(repo, ["rev-list", "--count", branch, ...remote, "--not", base, `--exclude=*/${branch}`, "--remotes"])).stdout)
}

// Merges the base into the branch as the App, keeping every commit the PR has. One that conflicts is undone unless told to leave it in progress.
async function mergeBase(path: string, base: string, identity: { name: string; email: string }, leave = false): Promise<"merged" | "conflicts" | { refused: string } | undefined> {
  const merging = async () => (await git(path, ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"], false)).exitCode === 0
  // A merge an earlier run left holds what its agent resolved so far.
  if (await merging()) return undefined
  // A put-back left in conflict waits for the Run's agent too; git won't merge over unmerged paths.
  if (await unresolved(path)) return undefined
  if ((await git(path, ["merge-base", "--is-ancestor", base, "HEAD"], false)).exitCode === 0) return undefined

  const env = identityEnv(identity)!
  // --no-ff, so a checkout set to merge.ff=only still merges.
  const merged = await git(path, ["-c", "commit.gpgsign=false", "merge", "--quiet", "--no-ff", "--no-edit", base], false, env)
  if (merged.exitCode === 0) return "merged"
  // Refused outright, as over uncommitted work, it changed nothing and there is nothing to hand on.
  if (!(await merging())) return { refused: merged.stderr || merged.stdout }
  if (!leave) await git(path, ["merge", "--abort"], false)

  return "conflicts"
}

// A kept worktree's uncommitted changes, saved as a commit on the one they were made on.
type Saved = { on: string; commit: string; ref: string; forced: string[] }

// Saves the worktree's uncommitted changes, minus protected paths, under a ref of fl0's own (never the shared stash), then cleans the worktree.
async function setAside(path: string, branch: string, protect: string[]): Promise<{ saved?: Saved; dropped: string[]; droppedRef?: string }> {
  // A merge an earlier run left holds its agent's resolution in the worktree, which is carried on as it is.
  if ((await git(path, ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"], false)).exitCode === 0) return { dropped: [] }
  // So does a put-back an earlier Run left in conflict: saved, its markers would read as resolved content and the note would lose them.
  if (await unresolved(path)) return { dropped: [] }
  if (!(await git(path, ["status", "--porcelain"])).stdout) return { dropped: [] }

  const on = (await git(path, ["rev-parse", "HEAD"])).stdout
  const gitDir = (await git(path, ["rev-parse", "--absolute-git-dir"])).stdout
  // A scratch index, so neither the worktree's own index nor what it has staged is changed by saving.
  const env = { ...process.env, GIT_INDEX_FILE: join(gitDir, "fl0-kept-index") } as Record<string, string>
  const guarded = protect.map(glob => `:(glob)${glob}`)
  try {
    // Seeded from the worktree's own index, so an ignored file the Run force-added is saved too, not lost to the clean.
    const index = join(gitDir, "index")
    if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE!)
    else await git(path, ["read-tree", on], true, env)
    await git(path, ["add", "-A"], true, env)
    // A Run can't have changed a protected path itself, so one changed in its kept tree is a stale copy and main's is kept.
    // -z, so a name git would quote, as one with an accent, reaches the reset as it is.
    const dropped = guarded.length ? (await execa("git", ["diff", "--cached", "--name-only", "-z", on, "--", ...guarded], { cwd: path, env })).stdout.split("\0").filter(Boolean) : []
    // A script or a person may have changed one on purpose, so the whole tree is kept under a ref of its own before they are left out.
    let droppedRef: string | undefined
    if (dropped.length) {
      const whole = (await git(path, ["write-tree"], true, env)).stdout
      const kept = (await git(path, ["-c", "user.name=fl0", "-c", "user.email=fl0@localhost", "commit-tree", whole, "-p", on, "-m", "fl0: kept changes with protected paths"])).stdout
      droppedRef = `refs/fl0/dropped/${branch}/${kept.slice(0, 12)}`
      await git(path, ["update-ref", droppedRef, kept])
      await git(path, ["reset", "-q", on, "--", ...dropped.map(p => `:(literal)${p}`)], true, env)
    }
    // Ignored files the Run force-added that HEAD lacks, staged again once back: unstaged, `git add -A` would skip them.
    const ignored = (await execa("git", ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"], { cwd: path, env })).stdout.split("\0").filter(Boolean)
    const inHead = new Set(ignored.length ? (await execa("git", ["ls-tree", "-r", "-z", "--name-only", on, "--", ...ignored.map(p => `:(literal)${p}`)], { cwd: path })).stdout.split("\0").filter(Boolean) : [])
    const forced = ignored.filter(p => !inHead.has(p))
    const tree = (await git(path, ["write-tree"], true, env)).stdout
    const commit = (await git(path, ["-c", "user.name=fl0", "-c", "user.email=fl0@localhost", "commit-tree", tree, "-p", on, "-m", "fl0: kept changes"])).stdout
    // A ref per save keeps it from git's garbage collection until it is back, and never overwrites one an earlier failed put-back named.
    const ref = `refs/fl0/kept/${branch}/${commit.slice(0, 12)}`
    await git(path, ["update-ref", ref, commit])
    // Clean, so the merge brings the base in whole and nothing kept stands in its way.
    await git(path, ["reset", "-q", "--hard", on])
    await git(path, ["clean", "-fdq"])

    return { saved: { on, commit, ref, forced }, dropped, ...(droppedRef && { droppedRef }) }
  } finally {
    rmSync(env.GIT_INDEX_FILE!, { force: true })
  }
}

// Applies the saved changes as a 3-way diff over what the worktree has now: a file the Run didn't change keeps the base's copy.
async function putBack(path: string, saved: Saved, kept: string) {
  // Read as bytes and untrimmed: a file that isn't UTF-8 would be mangled as text, and a patch's last line may be a blank context line.
  const patch = (await execa("git", ["diff", "--binary", "--full-index", saved.on, saved.commit], { cwd: path, stripFinalNewline: false, encoding: "buffer" })).stdout
  if (patch.length) {
    const unmerged = async () => (await git(path, ["diff", "--name-only", "--diff-filter=U"])).stdout.split("\n").filter(Boolean)
    // A base merge left in conflict has unmerged paths already, which say nothing about whether the apply took.
    const before = new Set(await unmerged())
    const applied = await execa("git", ["apply", "--3way", "--binary"], { cwd: path, input: patch, reject: false })
    const added = (await unmerged()).filter(p => !before.has(p))
    const conflicts = before.size + added.length > 0
    // Conflicts the apply made are left marked for the Run's agent, as a conflicting merge of the base is.
    if (applied.exitCode !== 0 && !added.length) {
      throw new Error(`git refused to put the Run's kept changes back over the new base: ${(applied.stderr || applied.stdout).trim()}; they are saved as ${saved.ref} (${saved.commit.slice(0, 7)}), apply them by hand in ${kept}`)
    }
    // --3way stages what it applies; unstaged, the worktree reads as the Run left it.
    if (!conflicts) await git(path, ["reset", "-q"])
    if (!conflicts && saved.forced.length) await git(path, ["add", "-f", "--", ...saved.forced.map(p => `:(literal)${p}`)])
  }
  await git(path, ["update-ref", "-d", saved.ref])
}

// Paths left unmerged, as by a put-back in conflict, which no merge in progress accounts for.
async function unresolved(path: string): Promise<boolean> {
  return (await git(path, ["diff", "--name-only", "--diff-filter=U"])).stdout.length > 0
}

// Said before the build, so a Run never builds on a branch that lacks the base; a kept worktree stays for the merge by hand.
function refusedMerge(branch: string, baseRef: string, kept: string | undefined, why: string): string {
  return `git refused to merge ${baseRef} into ${branch}, so the Run would build without it: ${why.trim()}${kept ? `; merge it by hand in ${kept}` : ""}`
}

// The worktree that has the branch checked out and no live run's lock on it, if any; a removal cut short is finished first.
async function keptWorktree(repo: string, branch: string): Promise<string | undefined> {
  const listed = (await git(repo, ["worktree", "list", "--porcelain"])).stdout.split("\n\n").map(entry => entry.split("\n"))
  const holder = listed.find(lines => lines.includes(`branch refs/heads/${branch}`))
  if (!holder) return undefined

  const path = holder[0]!.slice("worktree ".length)
  const lock = holder.find(line => line === "locked" || line.startsWith("locked "))
  // close() found nothing to lose before marking it; a folder already gone has nothing left to keep.
  if (lock === `locked ${REMOVING}` || (!lock && !existsSync(path))) {
    await git(repo, ["worktree", "unlock", path], false)
    // Without its .git file git won't remove it, but the mark says it is fl0's to delete.
    if ((await git(repo, ["worktree", "remove", "--force", path], false)).exitCode !== 0) rmSync(path, { recursive: true, force: true })
    await git(repo, ["worktree", "prune"])

    return undefined
  }

  return lock ? undefined : path
}

async function count(repo: string, revs: string[]): Promise<number> {
  return Number((await git(repo, ["rev-list", "--count", ...revs])).stdout)
}

// The remote's default branch: asked of the remote, else its last known HEAD, else main.
async function remoteDefault(repo: string, remote: string, timeout: number, env?: Record<string, string>): Promise<{ name: string; timedOut?: boolean }> {
  // Without an env to ask the remote with, only what was fetched before is known.
  const asked = env ? await git(repo, ["ls-remote", "--symref", remote, "HEAD"], false, env, timeout) : { exitCode: 1, stdout: "", timedOut: false }
  const said = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(asked.stdout)?.[1]
  if (asked.exitCode === 0 && said) return { name: said }

  const timedOut = asked.timedOut || undefined
  const known = await git(repo, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`], false)
  if (known.exitCode === 0 && known.stdout.startsWith(`${remote}/`)) return { name: known.stdout.slice(remote.length + 1), timedOut }

  return { name: "main", timedOut }
}

const seconds = (ms: number) => `${Math.round(ms / 100) / 10}s`

// No ssh key, agent or askpass program answers for a fetch; its auth comes only from fetchEnv.
const LOCKED_DOWN: Record<string, string> = {
  // Set but empty, git skips core.askPass and SSH_ASKPASS too; clearing those as well doesn't rely on that.
  GIT_ASKPASS: "",
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
  SSH_AUTH_SOCK: "",
  GIT_SSH_COMMAND: "ssh -F /dev/null -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityFile=/dev/null",
}

// An unauthenticated fetch: no credential helper or inherited auth header can supply a person's login.
function anonymousEnv(url: string): Record<string, string> {
  const config = [["credential.helper", ""], [`credential.${url}.helper`, ""], [`http.${url}.extraheader`, ""], ["core.askPass", ""]]
  const env: Record<string, string> = { GIT_CONFIG_PARAMETERS: "", GIT_CONFIG_COUNT: String(config.length) }
  config.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key!
    env[`GIT_CONFIG_VALUE_${i}`] = value!
  })

  return env
}

async function git(cwd: string, args: string[], reject = true, env?: Record<string, string>, timeout?: number, input?: string) {
  // A timed git leads its own process group: killing only git would leave its transport (ssh, upload-pack) holding the output open.
  const subprocess = execa("git", args, { cwd, reject: false, ...(env && { env }), ...(timeout && { detached: true }), ...(input !== undefined && { input }) })
  let timedOut = false
  let forceKill: NodeJS.Timeout | undefined
  const timer = timeout
    ? setTimeout(() => {
        timedOut = true
        killGroup(subprocess.pid, "SIGTERM")
        forceKill = setTimeout(() => killGroup(subprocess.pid, "SIGKILL"), 2_000)
      }, timeout)
    : undefined
  const result = await subprocess
  clearTimeout(timer)
  clearTimeout(forceKill)
  if (reject && result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`)

  return { exitCode: result.exitCode ?? 1, stdout: result.stdout.trim(), stderr: result.stderr.trim(), timedOut }
}

function killGroup(pid: number | undefined, signal: NodeJS.Signals) {
  if (!pid) return
  try {
    process.kill(-pid, signal)
  } catch {
    // The group has already gone.
  }
}
