import { execFileSync } from "node:child_process"
import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

// A copy of a workspace's protected files, in the worktree and git's index, so whatever changed them can be undone.
// Reading a command can't tell what it will write (cd, variables, scripts), so the guarantee comes from checking afterwards.
export class ProtectedFiles {
  private constructor(
    private readonly workspace: string,
    private readonly globs: string[],
    private readonly files: Map<string, Buffer>,
    private readonly index: Map<string, string> | undefined,
  ) {}

  static take(workspace: string, globs: string[]): ProtectedFiles {
    return new ProtectedFiles(workspace, globs, readFiles(workspace, globs), readIndex(workspace, globs))
  }

  // Puts every protected path back as it was taken, and returns the paths that had changed.
  restore(): string[] {
    if (!this.globs.length) return []
    const changed = new Set<string>()

    const now = readFiles(this.workspace, this.globs)
    for (const [path, bytes] of this.files) {
      if (now.get(path)?.equals(bytes)) continue
      mkdirSync(dirname(join(this.workspace, path)), { recursive: true })
      writeFileSync(join(this.workspace, path), bytes)
      changed.add(path)
    }
    for (const path of now.keys()) {
      if (this.files.has(path)) continue
      rmSync(join(this.workspace, path), { force: true })
      changed.add(path)
    }

    for (const path of this.restoreIndex()) changed.add(path)

    return [...changed].sort()
  }

  private restoreIndex(): string[] {
    if (!this.index) return []
    const now = readIndex(this.workspace, this.globs) ?? new Map<string, string>()
    const extra = [...now.keys()].filter(path => !this.index!.has(path))
    const differ = [...this.index].filter(([path, entry]) => now.get(path) !== entry)
    if (!extra.length && !differ.length) return []

    if (extra.length) git(this.workspace, ["update-index", "--force-remove", "-z", "--stdin"], extra.map(p => `${p}\0`).join(""))
    if (differ.length) git(this.workspace, ["update-index", "-z", "--index-info"], differ.map(([path, entry]) => `${entry}\t${path}\0`).join(""))

    return [...extra, ...differ.map(([path]) => path)]
  }
}

function readFiles(workspace: string, globs: string[]): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  if (!globs.length) return files

  for (const entry of globSync(globs, { cwd: workspace, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    files.set(path.slice(workspace.length + 1), readFileSync(path))
  }

  return files
}

// Each protected path's index entry, "<mode> <object> <stage>"; undefined when the workspace isn't a git checkout.
function readIndex(workspace: string, globs: string[]): Map<string, string> | undefined {
  if (!globs.length) return undefined
  let out: string
  try {
    out = git(workspace, ["ls-files", "--stage", "-z", "--", ...globs.map(g => `:(glob)${g}`)])
  } catch {
    return undefined
  }

  const index = new Map<string, string>()
  for (const line of out.split("\0")) {
    const tab = line.indexOf("\t")
    if (tab > 0) index.set(line.slice(tab + 1), line.slice(0, tab))
  }

  return index
}

function git(cwd: string, args: string[], input?: string): string {
  return execFileSync("git", args, { cwd, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] })
}
