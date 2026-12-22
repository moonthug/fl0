import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk"

export type ReadVerdict = { allowed: true } | { allowed: false; reason: string }

const ALLOW: ReadVerdict = { allowed: true }

// A bare Read/Grep/Glob could reach any file on the machine, such as the main checkout's .fl0/.env.
export class ReadScope {
  private readonly workspace: string

  constructor(workspace: string) {
    this.workspace = real(resolve(workspace))
  }

  check(tool: string, input: unknown): ReadVerdict {
    const fields = (input ?? {}) as Record<string, unknown>
    if (tool === "Read") return this.within(fields.file_path)
    if (tool === "Grep") return this.within(fields.path)
    if (tool === "Glob") {
      const path = this.within(fields.path)
      if (!path.allowed) return path

      return this.withinPattern(fields.pattern, typeof fields.path === "string" && fields.path ? fields.path : undefined)
    }

    return ALLOW
  }

  hook(): HookCallbackMatcher {
    return {
      matcher: "Read|Grep|Glob",
      hooks: [
        async input => {
          if (input.hook_event_name !== "PreToolUse") return {}
          const verdict = this.check(input.tool_name, input.tool_input)

          return verdict.allowed
            ? {}
            : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: verdict.reason } }
        },
      ],
    }
  }

  // A missing path means the tool uses the cwd, which is the workspace.
  private within(p: unknown, base = this.workspace): ReadVerdict {
    if (typeof p !== "string" || p === "") return ALLOW

    return this.inside(resolve(base, expandHome(p))) ? ALLOW : { allowed: false, reason: `${p} is outside the run's workspace` }
  }

  // Glob's pattern can climb out on its own, so its literal prefix is checked like a path.
  private withinPattern(pattern: unknown, path: string | undefined): ReadVerdict {
    if (typeof pattern !== "string" || pattern === "") return ALLOW
    const wildcard = pattern.search(/[*?[{]/)
    const literal = wildcard === -1 ? pattern : pattern.slice(0, pattern.lastIndexOf("/", wildcard) + 1)
    if (literal === "") return ALLOW
    const base = path ? resolve(this.workspace, expandHome(path)) : this.workspace

    return this.inside(resolve(base, expandHome(literal))) ? ALLOW : { allowed: false, reason: `${pattern} is outside the run's workspace` }
  }

  private inside(abs: string): boolean {
    const rel = relative(this.workspace, real(abs))

    return !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
  }
}

const expandHome = (p: string): string => (p === "~" ? homedir() : p.startsWith(`~${sep}`) || p.startsWith("~/") ? join(homedir(), p.slice(2)) : p)

// Resolves symlinks through the nearest existing ancestor, so a path that doesn't exist yet still compares correctly.
function real(abs: string): string {
  const rest: string[] = []
  let current = abs
  for (;;) {
    try {
      return join(realpathSync(current), ...rest.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return abs
      rest.push(basename(current))
      current = parent
    }
  }
}
