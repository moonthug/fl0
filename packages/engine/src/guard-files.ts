import { execFileSync } from "node:child_process"
import { chmodSync, globSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync, type Stats } from "node:fs"
import { dirname, join, sep } from "node:path"

// What sits at a protected path: a file with its bytes and permission bits, or a symlink with its target.
type Entry = { kind: "file"; bytes: Buffer; mode: number } | { kind: "link"; target: string }

// ls-files lists every protected path in one go, and an index that outgrows the default buffer mustn't read as no index.
const MAX_BUFFER = 1024 * 1024 * 1024

// A copy of a workspace's protected files, in the worktree and git's index, so whatever changed them can be undone.
// Reading a command can't tell what it will write (cd, variables, scripts), so the guarantee comes from checking afterwards.
export class ProtectedFiles {
  private constructor(
    private readonly workspace: string,
    private readonly globs: string[],
    private readonly entries: Map<string, Entry>,
    // The folders holding protected paths that were real folders, so one swapped for a symlink is put back before anything is written through it.
    private readonly folders: string[],
    private readonly index: Map<string, string> | undefined,
  ) {}

  // Throws when git can't say what its index holds, so the Node fails rather than running unguarded.
  static take(workspace: string, globs: string[]): ProtectedFiles {
    const entries = readEntries(workspace, globs)

    return new ProtectedFiles(workspace, globs, entries, realFolders(workspace, [...entries.keys()]), readIndex(workspace, globs))
  }

  // Puts every protected path back as it was taken, and returns the paths that had changed.
  restore(): string[] {
    if (!this.globs.length) return []
    const changed = new Set<string>()

    for (const folder of this.folders) {
      if (kindAt(join(this.workspace, folder)) === "dir") continue
      rmSync(join(this.workspace, folder), { recursive: true, force: true })
      mkdirSync(join(this.workspace, folder), { recursive: true })
      changed.add(folder)
    }

    const now = readEntries(this.workspace, this.globs)
    for (const [path, entry] of this.entries) {
      if (same(now.get(path), entry)) continue
      put(join(this.workspace, path), entry)
      changed.add(path)
    }
    for (const path of now.keys()) {
      if (this.entries.has(path)) continue
      rmSync(join(this.workspace, path), { recursive: true, force: true })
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

function readEntries(workspace: string, globs: string[]): Map<string, Entry> {
  const entries = new Map<string, Entry>()
  if (!globs.length) return entries

  for (const dirent of globSync(globs, { cwd: workspace, withFileTypes: true })) {
    const path = join(dirent.parentPath, dirent.name)
    const entry = entryAt(path, lstatSync(path))
    if (entry) entries.set(path.slice(workspace.length + 1), entry)
  }

  return entries
}

// Folders are left out: git keeps none, and a folder standing where a file was is cleared when the file goes back.
function entryAt(path: string, stats: Stats): Entry | undefined {
  if (stats.isSymbolicLink()) return { kind: "link", target: readlinkSync(path) }
  if (stats.isFile()) return { kind: "file", bytes: readFileSync(path), mode: stats.mode & 0o7777 }

  return undefined
}

function same(now: Entry | undefined, then: Entry): boolean {
  if (!now || now.kind !== then.kind) return false
  if (now.kind === "link") return now.target === (then as Extract<Entry, { kind: "link" }>).target
  const file = then as Extract<Entry, { kind: "file" }>

  return now.mode === file.mode && now.bytes.equals(file.bytes)
}

// Whatever stands at the path now goes first, so neither a symlink nor a folder there is written through.
function put(path: string, entry: Entry) {
  rmSync(path, { recursive: true, force: true })
  mkdirSync(dirname(path), { recursive: true })
  if (entry.kind === "link") return symlinkSync(entry.target, path)
  writeFileSync(path, entry.bytes, { flag: "wx" })
  chmodSync(path, entry.mode)
}

function kindAt(path: string): "dir" | "other" | "none" {
  try {
    return lstatSync(path).isDirectory() ? "dir" : "other"
  } catch {
    return "none"
  }
}

// Every folder between the workspace and each path that is a real folder now, shallowest first.
function realFolders(workspace: string, paths: string[]): string[] {
  const folders = new Set<string>()
  for (const path of paths) {
    const parts = path.split(sep).slice(0, -1)
    for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join(sep))
  }

  return [...folders].filter(f => kindAt(join(workspace, f)) === "dir").sort((a, b) => a.split(sep).length - b.split(sep).length)
}

// Each protected path's index entry, "<mode> <object> <stage>"; undefined only when the workspace isn't a git checkout.
function readIndex(workspace: string, globs: string[]): Map<string, string> | undefined {
  if (!globs.length || kindAt(workspace) !== "dir" || !isCheckout(workspace)) return undefined

  const out = git(workspace, ["ls-files", "--stage", "-z", "--", ...globs.map(g => `:(glob)${g}`)])
  const index = new Map<string, string>()
  for (const line of out.split("\0")) {
    const tab = line.indexOf("\t")
    if (tab > 0) index.set(line.slice(tab + 1), line.slice(0, tab))
  }

  return index
}

// Only git's own "not a git repository" means there is no index to guard; any other failure is thrown.
function isCheckout(workspace: string): boolean {
  try {
    return git(workspace, ["rev-parse", "--is-inside-work-tree"]).trim() === "true"
  } catch (err) {
    if (/not a git repository/i.test(String((err as { stderr?: unknown }).stderr ?? ""))) return false
    throw err
  }
}

function git(cwd: string, args: string[], input?: string): string {
  return execFileSync("git", args, { cwd, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: MAX_BUFFER })
}
