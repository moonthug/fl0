import { isAbsolute, matchesGlob, relative, resolve } from "node:path"
import type { HookCallbackMatcher, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk"
import { ProtectedFiles } from "./guard-files.ts"

export type Verdict = { allowed: true } | { allowed: false; reason: string }

export type GuardPolicy = { guard: string[]; protect: string[] }

// shared: the workspace is a person's own checkout, which nothing snapshots, so no afterBash puts a change back there.
export type GuardOptions = { shared?: boolean }

const EDIT_TOOLS: Record<string, string> = {
  Edit: "file_path",
  Write: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
}

const allowed: Verdict = { allowed: true }

// Enforces a flow's guard policy on every tool call an agent node makes. A run may never edit the policy or this code (ADR 0001).
export class Guard {
  private readonly patterns: RegExp[]
  private readonly files: ProtectedFiles

  constructor(
    private readonly policy: GuardPolicy,
    private readonly workspace: string,
    private readonly options: GuardOptions = {},
  ) {
    this.patterns = policy.guard.map(p => new RegExp(p))
    this.files = ProtectedFiles.take(workspace, policy.protect)
  }

  check(tool: string, input: unknown): Verdict {
    const fields = (input ?? {}) as Record<string, unknown>

    if (tool === "Bash") return this.checkCommand(String(fields.command ?? ""))

    const pathField = EDIT_TOOLS[tool]
    if (pathField) return this.checkPath(String(fields[pathField] ?? ""))

    return allowed
  }

  // A PreToolUse hook for the Agent SDK. It only ever denies; what is allowed stays up to the node's tools.
  hook(): HookCallbackMatcher {
    return {
      hooks: [
        async input => {
          if (input.hook_event_name !== "PreToolUse") return {}

          const verdict = this.check(input.tool_name, input.tool_input)

          return verdict.allowed ? {} : deny(verdict.reason)
        },
      ],
    }
  }

  // A PostToolUse hook for Bash: the PreToolUse check reads only the command's text, so whatever a command changed in a protected path is put back.
  afterBash(): HookCallbackMatcher {
    return {
      matcher: "Bash",
      hooks: [
        async input => {
          if (input.hook_event_name !== "PostToolUse") return {}
          const changed = this.files.restore()
          if (!changed.length) return {}

          return {
            hookSpecificOutput: {
              hookEventName: "PostToolUse",
              additionalContext: `That command changed protected files, which fl0 has put back: ${changed.join(", ")}. A flow run may not change them; leave them as they are.`,
            },
          }
        },
      ],
    }
  }

  private checkCommand(command: string): Verdict {
    const pattern = this.patterns.find(p => p.test(command))
    if (pattern) return { allowed: false, reason: `the flow's guard policy blocks commands matching /${pattern.source}/` }

    // In a worktree a command may read protected paths: afterBash puts back whatever it changed, as text can't tell a read from a write.
    if (!this.options.shared) return allowed

    // Nothing puts a shared workspace back, so there a command that names a protected path is refused outright.
    const named = this.policy.protect.find(glob => {
      const prefix = literalPrefix(glob)

      return prefix !== "" && command.includes(prefix)
    })

    return named ? { allowed: false, reason: `${named} is protected; in a shared workspace commands may not name it` } : allowed
  }

  private checkPath(path: string): Verdict {
    const rel = relative(this.workspace, resolve(this.workspace, path))
    if (rel.startsWith("..") || isAbsolute(rel)) return { allowed: false, reason: `${path} is outside the run's workspace` }

    const glob = this.policy.protect.find(g => matchesGlob(rel, g))

    return glob ? { allowed: false, reason: `${rel} is protected by ${glob}; a flow run may not change it` } : allowed
  }
}

// The part of a glob before its first wildcard: "flows/**" gives "flows/".
function literalPrefix(glob: string): string {
  const wildcard = glob.search(/[*?[{]/)

  return wildcard === -1 ? glob : glob.slice(0, wildcard)
}

function deny(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  }
}
