import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, flowHash, openDb } from "@fl0/db"
import { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { importFromGit } from "./git-history.ts"

const bugFix = (version: number, prompt: string) => ({
  id: "bug-fix", name: "Bug fix", version, policy: { budgetUsd: 5 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
    { id: "fix", type: "agent", label: "Fix", prompt, output: {}, x: 200, y: 0 },
    { id: "done", type: "end", label: "Done", x: 400, y: 0 },
  ],
  edges: [{ id: "s-f", from: { node: "start", port: "out" }, to: { node: "fix", port: "in" } }, { id: "f-d", from: { node: "fix", port: "out" }, to: { node: "done", port: "in" } }],
})

// A repo of its own with a Flow file, committed at fixed times so savedAt can be checked.
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "fl0-git-history-"))
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" }
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8" }).trim()
  git("init", "-q")
  git("config", "user.name", "Dev")
  git("config", "user.email", "dev@example.com")
  mkdirSync(join(dir, ".fl0", "flows"), { recursive: true })
  const file = join(dir, ".fl0", "flows", "bug-fix.json")
  let day = 1
  const commit = (content: unknown, subject: string) => {
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2))
    git("add", "-A")
    const date = `2026-03-0${day++}T10:00:00Z`
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", subject], { env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })

    return git("rev-parse", "HEAD")
  }

  return { dir, file, git, commit }
}

const history = () => new FlowVersions(openDb(":memory:"))

describe("importFromGit", () => {
  it("records each commit of the Flow's file as a git version with its sha, time, subject and parent", () => {
    const { file, commit } = repo()
    const shas = [commit(bugFix(1, "Fix it."), "Add bug-fix"), commit(bugFix(2, "Fix it."), "Bump bug-fix"), commit(bugFix(2, "Fix it, with a test."), "Ask for a test (#7)")]
    const versions = history()

    expect(importFromGit(file, "bug-fix", versions)).toEqual({ ok: true, imported: 3, known: 0, invalid: 0, other: 0 })
    const rows = versions.list("bug-fix").sort((a, b) => a.savedAt.localeCompare(b.savedAt))
    const hashes = [bugFix(1, "Fix it."), bugFix(2, "Fix it."), bugFix(2, "Fix it, with a test.")].map(f => flowHash(Flow.parse(f)))
    expect(rows.map(r => ({ version: r.version, hash: r.hash, source: r.source, commit: r.commit, savedAt: r.savedAt, note: r.note, by: r.by, parentVersion: r.parentVersion, parentHash: r.parentHash }))).toEqual([
      { version: 1, hash: hashes[0], source: "git", commit: shas[0], savedAt: "2026-03-01T10:00:00.000Z", note: "Add bug-fix", by: null, parentVersion: null, parentHash: null },
      { version: 2, hash: hashes[1], source: "git", commit: shas[1], savedAt: "2026-03-02T10:00:00.000Z", note: "Bump bug-fix", by: null, parentVersion: 1, parentHash: hashes[0] },
      { version: 2, hash: hashes[2], source: "git", commit: shas[2], savedAt: "2026-03-03T10:00:00.000Z", note: "Ask for a test (#7)", by: null, parentVersion: 2, parentHash: hashes[1] },
    ])
  })

  it("imports nothing new the second time", () => {
    const { file, commit } = repo()
    commit(bugFix(1, "Fix it."), "Add bug-fix")
    commit(bugFix(2, "Fix it."), "Bump bug-fix")
    commit(bugFix(2, "Fix it, with a test."), "Ask for a test")
    const versions = history()
    importFromGit(file, "bug-fix", versions)

    expect(importFromGit(file, "bug-fix", versions)).toEqual({ ok: true, imported: 0, known: 3, invalid: 0, other: 0 })
    expect(versions.list("bug-fix")).toHaveLength(3)
  })

  it("skips and counts a commit whose file isn't JSON or isn't a Flow, and imports the rest", () => {
    const { file, commit } = repo()
    commit(bugFix(1, "Fix it."), "Add bug-fix")
    commit("{ not json", "Break it")
    commit({ id: "bug-fix", version: 2 }, "Half a Flow")
    commit(bugFix(2, "Fix it."), "Mend it")
    const versions = history()

    expect(importFromGit(file, "bug-fix", versions)).toEqual({ ok: true, imported: 2, known: 0, invalid: 2, other: 0 })
    expect(versions.get("bug-fix", 2)).toMatchObject({ parentVersion: 1 })
  })

  it("follows the file across a rename", () => {
    const { dir, file, git, commit } = repo()
    commit(bugFix(1, "Fix it."), "Add bug-fix")
    mkdirSync(join(dir, "flows"))
    git("mv", ".fl0/flows/bug-fix.json", "flows/bug-fix.json")
    git("commit", "-q", "-m", "Move it")
    const moved = join(dir, "flows", "bug-fix.json")
    writeFileSync(moved, JSON.stringify(bugFix(2, "Fix it.")))
    git("commit", "-q", "-am", "Bump it")
    const versions = history()

    expect(importFromGit(moved, "bug-fix", versions)).toEqual({ ok: true, imported: 2, known: 1, invalid: 0, other: 0 })
    expect(readFileSync(moved, "utf8")).toBe(JSON.stringify(bugFix(2, "Fix it.")))
  })

  it("skips and counts the commits of another Flow that git follows into, and links no parent through them", () => {
    const { dir, file, git, commit } = repo()
    const feature = join(dir, ".fl0", "flows", "feature.json")
    const featureAt = (version: number) => ({ ...bugFix(version, "Build it."), id: "feature", name: "Feature" })
    writeFileSync(feature, JSON.stringify(featureAt(1), null, 2))
    git("add", "-A")
    git("commit", "-q", "-m", "Add feature")
    writeFileSync(feature, JSON.stringify(featureAt(2), null, 2))
    git("commit", "-q", "-am", "Bump feature")
    // bug-fix.json starts as feature.json renamed with its id changed, which git --follow takes for the same file.
    git("mv", feature, file)
    commit({ ...featureAt(2), id: "bug-fix", name: "Bug fix" }, "Make bug-fix from feature")
    const versions = history()

    expect(importFromGit(file, "bug-fix", versions)).toEqual({ ok: true, imported: 1, known: 0, invalid: 0, other: 2 })
    expect(versions.list("feature")).toEqual([])
    expect(versions.list("bug-fix")).toMatchObject([{ version: 2, parentVersion: null, parentHash: null }])
  })

  it("imports nothing from a repo with no commits yet", () => {
    const { file } = repo()
    writeFileSync(file, JSON.stringify(bugFix(1, "Fix it.")))

    expect(importFromGit(file, "bug-fix", history())).toEqual({ ok: true, imported: 0, known: 0, invalid: 0, other: 0 })
  })

  it("says so outside a git repo", () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-no-git-"))
    const file = join(dir, "bug-fix.json")
    writeFileSync(file, JSON.stringify(bugFix(1, "Fix it.")))

    expect(importFromGit(file, "bug-fix", history())).toEqual({ ok: false })
  })
})
