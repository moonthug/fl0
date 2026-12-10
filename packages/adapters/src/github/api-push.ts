import type { Identity } from "./app.ts"
import type { GithubClient } from "./client.ts"
import { GhError } from "./gh.ts"

type RunGit = (what: string, args: string[], opts?: { encoding?: "base64" }) => Promise<string>
type TreeEntry = { path: string; mode: string; type: "blob" | "commit"; sha: string | null }

export interface ApiPush {
  repo: string
  branch: string
  force: boolean
  identity: Identity
  // Remotes in the workspace that name this repo; what they track is already on GitHub.
  remotes: string[]
  // The workspace, for git calls allowed to fail.
  path: string
  git: RunGit
  post: <T>(method: string, path: string, body: unknown) => Promise<T>
}

// Sends HEAD's new commits to GitHub through its git API, so GitHub makes them as the App and signs them (Verified, committer GitHub).
// The worktree then points at GitHub's commits, whose trees match the local ones.
export async function pushThroughApi(client: GithubClient, push: ApiPush): Promise<void> {
  const { repo, branch, git, post } = push
  const refArgs = ["api", `repos/${repo}/git/ref/heads/${branch}`]
  const ref = await client.raw(refArgs)
  if (ref.exitCode !== 0 && !/HTTP 404/.test(ref.stderr)) throw new GhError(refArgs, ref)
  const remote = ref.exitCode === 0 ? (JSON.parse(ref.stdout) as { object: { sha: string } }).object.sha : undefined

  const head = (await git("read HEAD of", ["rev-parse", "HEAD"])).trim()
  // The API has no compare-and-swap, so the remote's head is a base too: a commit another writer pushed is never rebuilt on top of silently.
  const known = remote && (await client.git(["-C", push.path, "cat-file", "-e", `${remote}^{commit}`], {}).then(r => r.exitCode === 0, () => false))
  const not = [...push.remotes.map(name => `--remotes=${name}`), ...(known ? [remote] : [])]
  const listed = await git("list the commits to send to", ["rev-list", "--reverse", "--topo-order", "HEAD", ...(not.length ? ["--not", ...not] : [])])
  const commits = listed.split("\n").filter(Boolean)
  if (commits.length === 0 && head === remote) return

  const mapped = new Map<string, string>()
  const trees = new Map<string, string>()
  const blobs = new Map<string, string>()
  for (const c of commits) {
    const [, ...parents] = (await git("read parents in", ["rev-list", "--parents", "-n1", c])).trim().split(" ")
    if (parents.length === 0) throw new Error(`github: push can't send ${c} to ${repo} ${branch}: it is a root commit, with nothing on GitHub to build on`)
    const onGithub = parents.map(p => mapped.get(p) ?? p)
    const baseTree = trees.get(onGithub[0]!) ?? (await client.json<{ tree: { sha: string } }>(["api", `repos/${repo}/git/commits/${onGithub[0]}`])).tree.sha

    const tree: TreeEntry[] = []
    const diff = (await git("diff", ["diff-tree", "-r", "-z", "--no-renames", "--no-commit-id", "--raw", parents[0]!, c])).split("\0")
    for (let i = 0; i + 1 < diff.length; i += 2) {
      const [oldMode, newMode, , sha, status] = diff[i]!.replace(/^:/, "").split(" ")
      const path = diff[i + 1]!
      if (status === "D") tree.push({ path, mode: oldMode!, type: oldMode === "160000" ? "commit" : "blob", sha: null })
      else if (newMode === "160000") tree.push({ path, mode: newMode, type: "commit", sha: sha! })
      else {
        let uploaded = blobs.get(sha!)
        if (!uploaded) {
          const content = await git("read a blob in", ["cat-file", "blob", sha!], { encoding: "base64" })
          uploaded = (await post<{ sha: string }>("POST", "git/blobs", { content, encoding: "base64" })).sha
          blobs.set(sha!, uploaded)
        }
        tree.push({ path, mode: newMode!, type: "blob", sha: uploaded })
      }
    }
    const madeTree = tree.length ? (await post<{ sha: string }>("POST", "git/trees", { base_tree: baseTree, tree })).sha : baseTree

    // The raw object, so the message reaches GitHub byte for byte.
    const raw = Buffer.from(await git("read", ["cat-file", "commit", c], { encoding: "base64" }), "base64").toString("utf8")
    const message = raw.slice(raw.indexOf("\n\n") + 2)
    const date = (await git("read the date of", ["log", "-1", "--format=%aI", c])).trim()
    // No committer, so GitHub commits it and signs it.
    const made = await post<{ sha: string; tree: { sha: string } }>("POST", "git/commits", {
      message, tree: madeTree, parents: onGithub,
      author: { name: push.identity.name, email: push.identity.email, date },
    })
    mapped.set(c, made.sha)
    trees.set(made.sha, made.tree?.sha ?? madeTree)
  }

  const newHead = mapped.get(head) ?? head
  try {
    // A lease, as git push's is: a forced move fails if someone else moved the branch since it was read; the gap to the update stays.
    if (remote && push.force) {
      const now = await client.json<{ object: { sha: string } }>(refArgs)
      if (now.object.sha !== remote) throw new Error(`the branch moved to ${now.object.sha} while push ran`)
    }
    // Unforced, GitHub refuses a move that isn't a fast-forward, as git push does.
    if (remote) await post("PATCH", `git/refs/heads/${branch}`, { sha: newHead, force: push.force })
    else await post("POST", "git/refs", { ref: `refs/heads/${branch}`, sha: newHead })
  } catch (err) {
    throw new Error(`github: push to ${repo} ${branch} failed: ${(err as Error).message}`)
  }

  // Moves whichever branch HEAD names, or a detached HEAD; the trees match, so the index and worktree stay clean.
  if (newHead !== head) await git("point the worktree at", ["update-ref", "HEAD", newHead, head])
}
