import { execFileSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { dirname, relative } from "node:path"
import { flowHash, type FlowVersions } from "@fl0/db"
import { Flow } from "@fl0/graph"

// `other` counts commits whose file held another Flow, which --follow can reach through a rename of a similar file.
export type GitImport = { ok: true; imported: number; known: number; invalid: number; other: number } | { ok: false }

type Commit = { sha: string; at: string; subject: string; path: string }

const SEP = "\x1f"

// Records each committed version of a Flow's file, oldest first; it only reads git, never checking out or touching the working tree.
export function importFromGit(file: string, id: string, versions: Pick<FlowVersions, "get" | "see">): GitImport {
  const dir = dirname(file)
  const gitIn = (cwd: string) => (...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
  let top: string
  try {
    top = gitIn(dir)("rev-parse", "--show-toplevel").trim()
  } catch {
    return { ok: false }
  }

  // Paths in a log are relative to where git runs, so it runs at the top of the repo.
  const git = gitIn(top)
  const result = { ok: true as const, imported: 0, known: 0, invalid: 0, other: 0 }
  // git log fails on a repo with no commits yet, which has no history to import.
  if (!hasCommits(git)) return result
  let parent: { version: number; hash: string } | undefined
  for (const commit of commits(git, relative(top, realpathSync(file)))) {
    const flow = parse(() => git("show", `${commit.sha}:${commit.path}`))
    if (!flow) {
      result.invalid++
      continue
    }
    if (flow.id !== id) {
      result.other++
      continue
    }
    const hash = flowHash(flow)
    if (versions.get(flow.id, flow.version, hash)) result.known++
    else {
      versions.see(flow, { source: "git", commit: commit.sha, savedAt: commit.at, note: commit.subject, ...(parent && { parentVersion: parent.version, parentHash: parent.hash }) })
      result.imported++
    }
    parent = { version: flow.version, hash }
  }

  return result
}

function hasCommits(git: (...args: string[]) => string): boolean {
  try {
    git("rev-parse", "--verify", "--quiet", "HEAD")

    return true
  } catch {
    return false
  }
}

// Oldest first, each with the file's path at that commit, since --follow tracks it across renames.
function commits(git: (...args: string[]) => string, path: string): Commit[] {
  const out = git("log", "--follow", "--name-only", `--format=${SEP}%H${SEP}%cI${SEP}%s`, "--", path)

  return out
    .split(`\n${SEP}`)
    .map(chunk => chunk.replace(/^\x1f/, ""))
    .filter(Boolean)
    .map(chunk => {
      const [sha, at, rest] = chunk.split(SEP) as [string, string, string]
      const [subject, ...names] = rest.split("\n")

      return { sha, at: new Date(at).toISOString(), subject: subject!, path: names.find(Boolean) ?? path }
    })
    .reverse()
}

// Parsing migrates a Flow saved in an older format; a commit whose file isn't JSON or isn't a Flow gives undefined.
function parse(read: () => string): Flow | undefined {
  try {
    const result = Flow.safeParse(JSON.parse(read()))

    return result.success ? result.data : undefined
  } catch {
    return undefined
  }
}
