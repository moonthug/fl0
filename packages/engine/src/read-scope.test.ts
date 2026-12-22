import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { ReadScope } from "./read-scope.ts"

const root = mkdtempSync(join(tmpdir(), "fl0-read-scope-"))
const ws = join(root, "ws")
const outside = join(root, "outside")
mkdirSync(join(ws, "sub"), { recursive: true })
mkdirSync(join(outside, ".fl0"), { recursive: true })
writeFileSync(join(ws, "a.txt"), "a")
writeFileSync(join(outside, ".fl0", ".env"), "SECRET=x")
symlinkSync(join(outside, ".fl0", ".env"), join(ws, "link"))
symlinkSync(outside, join(ws, "dirlink"))
symlinkSync(join(ws, "a.txt"), join(ws, "innerlink"))

afterAll(() => rmSync(root, { recursive: true, force: true }))

const scope = new ReadScope(ws)
const denied = (tool: string, input: unknown) => expect(scope.check(tool, input).allowed, JSON.stringify(input)).toBe(false)
const allowed = (tool: string, input: unknown) => expect(scope.check(tool, input).allowed, JSON.stringify(input)).toBe(true)

describe("ReadScope", () => {
  it("denies a Read outside the workspace and names the path", () => {
    expect(scope.check("Read", { file_path: "../outside/.fl0/.env" })).toEqual({
      allowed: false,
      reason: "../outside/.fl0/.env is outside the run's workspace",
    })
    denied("Read", { file_path: "../.fl0/.env" })
    denied("Read", { file_path: join(outside, ".fl0", ".env") })
    denied("Read", { file_path: "/etc/hosts" })
    denied("Read", { file_path: "~/.ssh/id_rsa" })
    denied("Read", { file_path: join(homedir(), ".ssh", "id_rsa") })
  })

  it("allows a Read inside the workspace", () => {
    allowed("Read", { file_path: "a.txt" })
    allowed("Read", { file_path: join(ws, "a.txt") })
    allowed("Read", { file_path: "sub/../a.txt" })
    allowed("Read", { file_path: "sub/missing/new.txt" })
    allowed("Read", { file_path: "..foo" })
    allowed("Read", { file_path: "innerlink" })
  })

  it("denies a symlink inside the workspace that leads outside it", () => {
    denied("Read", { file_path: "link" })
    denied("Read", { file_path: "dirlink" })
    denied("Read", { file_path: "dirlink/.fl0/.env" })
    denied("Read", { file_path: "dirlink/missing.txt" })
  })

  it("denies Grep and Glob with an outside path, and allows them with none", () => {
    denied("Grep", { pattern: "x", path: "../outside" })
    denied("Glob", { pattern: "*", path: "/tmp" })
    allowed("Grep", { pattern: "x" })
    allowed("Grep", { pattern: "x", path: "" })
    allowed("Glob", { pattern: "**/*.ts" })
    allowed("Grep", { pattern: "x", path: "sub" })
  })

  it("denies a Glob whose pattern climbs out of the workspace", () => {
    denied("Glob", { pattern: "../outside/**" })
    denied("Glob", { pattern: "../../.fl0/*" })
    denied("Glob", { pattern: `${outside}/**/.env` })
    allowed("Glob", { pattern: `${ws}/**/*.txt` })
    allowed("Glob", { pattern: "sub/../*.txt" })
  })

  it("leaves other tools alone", () => {
    allowed("Edit", { file_path: "/etc/hosts" })
    allowed("Bash", { command: "cat /etc/hosts" })
  })

  it("denies through its PreToolUse hook", async () => {
    const matcher = scope.hook()
    expect(matcher.matcher).toBe("Read|Grep|Glob")
    const run = (file_path: string) =>
      matcher.hooks[0]!(
        { hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path }, tool_use_id: "t", session_id: "s", transcript_path: "", cwd: ws },
        "t",
        { signal: new AbortController().signal },
      )

    expect(await run("../outside/.fl0/.env")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "../outside/.fl0/.env is outside the run's workspace",
      },
    })
    expect(await run("a.txt")).toEqual({})
  })

  it("works when the workspace doesn't exist yet", () => {
    const missing = new ReadScope(join(root, "nope"))
    expect(missing.check("Read", { file_path: "/etc/hosts" }).allowed).toBe(false)
    expect(missing.check("Read", { file_path: "a.txt" }).allowed).toBe(true)
  })
})
