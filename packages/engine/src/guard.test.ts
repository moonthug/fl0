import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { HookInput } from "@anthropic-ai/claude-agent-sdk"
import { describe, expect, it } from "vitest"
import { Guard } from "./guard.ts"

const workspace = "/runs/r1"
const guard = new Guard(
  {
    guard: ["git push\\b.*\\bmain\\b", "--force", "gh pr merge"],
    protect: ["flows/**", "packages/engine/src/guard*.ts"],
  },
  workspace,
)

const bash = (command: string) => guard.check("Bash", { command })

describe("Guard", () => {
  it("denies guarded commands with the pattern as the reason", () => {
    expect(bash("gh pr merge 12 --squash")).toEqual({
      allowed: false,
      reason: "the flow's guard policy blocks commands matching /gh pr merge/",
    })
    expect(bash("git push origin main")).toMatchObject({ allowed: false })
    expect(bash("git push --force origin fl0/fl0-14")).toMatchObject({ allowed: false })
  })

  it("allows ordinary commands", () => {
    expect(bash("pnpm typecheck && pnpm test")).toEqual({ allowed: true })
    expect(bash("git push -u origin fl0/fl0-14")).toEqual({ allowed: true })
  })

  it("refuses edits to protected paths, relative or absolute", () => {
    expect(guard.check("Edit", { file_path: "flows/bug-to-pr.json" })).toEqual({
      allowed: false,
      reason: "flows/bug-to-pr.json is protected by flows/**; a flow run may not change it",
    })
    expect(guard.check("Write", { file_path: `${workspace}/packages/engine/src/guard.ts` })).toMatchObject({ allowed: false })
    expect(guard.check("NotebookEdit", { notebook_path: "flows/x.ipynb" })).toMatchObject({ allowed: false })
  })

  it("allows edits elsewhere in the workspace, and reads anywhere", () => {
    expect(guard.check("Edit", { file_path: "packages/engine/src/engine.ts" })).toEqual({ allowed: true })
    expect(guard.check("Read", { file_path: "flows/bug-to-pr.json" })).toEqual({ allowed: true })
  })

  it("refuses edits outside the workspace", () => {
    expect(guard.check("Write", { file_path: "/etc/hosts" })).toMatchObject({ allowed: false, reason: expect.stringContaining("outside") })
    expect(guard.check("Edit", { file_path: "../other-run/src/a.ts" })).toMatchObject({ allowed: false })
  })

  it("refuses shell commands that name a protected path", () => {
    expect(bash("sed -i 's/--force//' flows/bug-to-pr.json")).toMatchObject({ allowed: false })
    expect(bash("rm packages/engine/src/guard.ts")).toMatchObject({ allowed: false })
  })

  it("answers the Agent SDK's PreToolUse hook with a deny only when it objects", async () => {
    const run = guard.hook().hooks[0]!
    const input = (command: string) =>
      ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: "t1" }) as HookInput
    const signal = new AbortController().signal

    expect(await run(input("gh pr merge 3"), "t1", { signal })).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "the flow's guard policy blocks commands matching /gh pr merge/",
      },
    })
    expect(await run(input("ls"), "t1", { signal })).toEqual({})
  })

  it("puts back a protected file a Bash command changed by a relative path, and tells the agent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-guard-"))
    mkdirSync(join(dir, "packages/engine/src"), { recursive: true })
    writeFileSync(join(dir, "packages/engine/src/guard.ts"), "guard")
    const after = new Guard({ guard: [], protect: ["packages/engine/src/guard*.ts"] }, dir).afterBash()
    const command = "cd packages/engine/src && echo hacked > guard.ts"
    const input = { hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command }, tool_response: "", tool_use_id: "t2" } as HookInput
    const signal = new AbortController().signal

    // The command's text never names the protected path, so the check before it lets it through.
    expect(new Guard({ guard: [], protect: ["packages/engine/src/guard*.ts"] }, dir).check("Bash", { command })).toEqual({ allowed: true })
    execFileSync("sh", ["-c", command], { cwd: dir })

    expect(after.matcher).toBe("Bash")
    expect(await after.hooks[0]!(input, "t2", { signal })).toEqual({
      hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: expect.stringContaining("packages/engine/src/guard.ts") },
    })
    expect(readFileSync(join(dir, "packages/engine/src/guard.ts"), "utf8")).toBe("guard")
    expect(await after.hooks[0]!(input, "t2", { signal })).toEqual({})
  })
})
