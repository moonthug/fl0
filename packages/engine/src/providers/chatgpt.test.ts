import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { NodeLogEntry } from "../executor.ts"
import { commitAs, commitEnv } from "../git-env.ts"
import { PROCESS_RULE } from "../workspaces/note.ts"
import { ChatGptRunner, containsSignals, costOf, isReadOnly, type CodexProcess, type SpawnCodex } from "./chatgpt.ts"
import { drain, type RunnerRequest } from "./runner.ts"

const schema = { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] }

// Plays back Codex's JSONL events, recording the arguments it was started with; it stops early when killed.
function fakeCodex(events: object[], exit = { code: 0, stderr: "" }) {
  const calls: { args: string[]; env: NodeJS.ProcessEnv }[] = []
  let killed = false
  const spawn: SpawnCodex = (args, { env }) => {
    calls.push({ args, env })
    const lines = (async function* () {
      for (const e of events) {
        if (killed) return
        yield JSON.stringify(e)
      }
    })()
    const proc: CodexProcess = { lines, kill: () => { killed = true }, exited: Promise.resolve(exit) }

    return proc
  }

  return { spawn, calls, wasKilled: () => killed }
}

// Event shapes as OpenAI documents `codex exec --json` (learn.chatgpt.com/docs/non-interactive-mode).
const finished = (output: unknown, usage: Record<string, number> = { input_tokens: 1_000_000, cached_input_tokens: 0, output_tokens: 100_000, reasoning_output_tokens: 0 }) => [
  { type: "thread.started", thread_id: "t-1" },
  { type: "item.completed", item: { id: "i9", type: "agent_message", text: JSON.stringify(output) } },
  { type: "turn.completed", usage },
]

// Codex's sandbox as on macOS, where a command can't signal a process outside it.
const contained = async () => true

const apiKeyEnv = { OPENAI_API_KEY: "sk-test-not-real" }

// Codex reports a command as `bash -lc '<command>'`, with each `'` inside written as `'"'"'`.
const wrapped = (command: string) => `bash -lc '${command.replaceAll("'", `'"'"'`)}'`

function request(over: Partial<RunnerRequest> = {}): RunnerRequest {
  return {
    prompt: "Review the diff", tools: ["Read", "Glob", "Grep"], skills: [], cwd: mkdtempSync(join(tmpdir(), "fl0-codex-")),
    output: schema, budgetUsd: 10, maxTurns: 10, policy: { budgetUsd: 5 } as RunnerRequest["policy"], signal: new AbortController().signal,
    ...over,
  }
}

async function run(runner: ChatGptRunner, req = request()) {
  const log: NodeLogEntry[] = []
  const result = await drain(runner.start(req), e => log.push(e))

  return { result, log }
}

describe("ChatGptRunner", () => {
  it("adds the worktree's rules to the prompt in a folder the Run owns, and only the process rule in a person's own", async () => {
    const codex = fakeCodex(finished({ summary: "ok" }))
    const req = request()
    execFileSync("git", ["init", "-q", req.cwd])

    await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), req)
    await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), { ...req, shared: true })

    expect(codex.calls[0]!.args.at(-1)).toMatch(/^Review the diff\n\n.*Never rebase, squash, amend or reset/s)
    expect(codex.calls[1]!.args.at(-1)).toBe(`Review the diff\n\n${PROCESS_RULE}`)
  })

  it("tells every agent to stop only its own processes, a reader too, as Codex runs commands for it, even in a person's own folder", async () => {
    const codex = fakeCodex(finished({ summary: "ok" }))
    const req = request({ tools: ["Read", "Bash"] })

    await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), { ...req, shared: true })
    await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request())

    expect(codex.calls[0]!.args.at(-1)).toBe(`Review the diff\n\n${PROCESS_RULE}`)
    expect(codex.calls[1]!.args.at(-1)).toContain(PROCESS_RULE)
  })

  it.each([[wrapped("killall node")], [wrapped("pkill -f server.ts")], [`bash -lc "kill $(pgrep -f vite)"`]])("stops the Run when an agent that may run commands runs %s", async command => {
    const codex = fakeCodex([{ type: "item.started", item: { id: "i1", type: "command_execution", command } }, ...finished({ summary: "x" })])
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request({ tools: ["Read", "Bash"] }))

    expect(result).toMatchObject({ kind: "failed", cause: "agent:tool_denied", reason: expect.stringMatching(/by name or pattern/) })
    expect(codex.wasKilled()).toBe(true)
  })

  it("refuses to start, before any command can run, where Codex's sandbox lets a command signal processes outside it", async () => {
    const codex = fakeCodex(finished({ summary: "ok" }))
    const modes: string[] = []
    const leaky = async (mode: string) => (modes.push(mode), false)
    const { result } = await run(new ChatGptRunner({ contained: leaky, spawn: codex.spawn, env: apiKeyEnv }), request({ tools: ["Read", "Edit", "Bash"] }))

    expect(result).toMatchObject({ kind: "failed", cause: "agent:tool_denied", reason: expect.stringMatching(/signal processes outside it/) })
    expect(codex.calls).toHaveLength(0)
    expect(modes).toEqual(["workspace-write"])
  })

  it("asks Codex's sandbox once per mode, however many Nodes that may run commands start, and never for a reader", async () => {
    const codex = fakeCodex(finished({ summary: "ok" }))
    const modes: string[] = []
    const runner = new ChatGptRunner({ contained: async mode => (modes.push(mode), true), spawn: codex.spawn, env: apiKeyEnv })
    await run(runner)
    await run(runner, request({ tools: ["Read", "Bash"] }))
    await run(runner, request({ tools: ["Read", "Bash"] }))
    await run(runner, request({ tools: ["Edit", "Bash"] }))

    expect(modes).toEqual(["read-only", "workspace-write"])
    expect(codex.calls).toHaveLength(4)
  })

  it("fails a Node with Bash when the probe can't tell, saying the probe failed, and asks again next time", async () => {
    const codex = fakeCodex(finished({ summary: "ok" }))
    const answers: (boolean | { failed: string })[] = [{ failed: "timed out after 20s" }, true]
    const runner = new ChatGptRunner({ contained: async () => answers.shift()!, spawn: codex.spawn, env: apiKeyEnv })
    const first = await run(runner, request({ tools: ["Read", "Bash"] }))
    const second = await run(runner, request({ tools: ["Read", "Bash"] }))

    expect(first.result).toMatchObject({ kind: "failed", cause: "agent:tool_denied", reason: expect.stringMatching(/couldn't check.*timed out after 20s/) })
    expect(first.result).not.toMatchObject({ reason: expect.stringMatching(/signal processes outside it/) })
    expect(second.result.kind).toBe("finished")
    expect(codex.calls).toHaveLength(1)
  })

  it("starts a reader wherever Codex's sandbox leaks signals, as it may run only commands that read", async () => {
    const codex = fakeCodex(finished({ summary: "ok" }))
    const { result } = await run(new ChatGptRunner({ contained: async () => false, spawn: codex.spawn, env: apiKeyEnv }))

    expect(result.kind).toBe("finished")
  })

  it("lets an agent stop the server it started through a variable holding its pid", async () => {
    const command = wrapped("pnpm dev & PID=$!; sleep 5; curl -s localhost:3001; kill $PID")
    const codex = fakeCodex([
      { type: "item.started", item: { id: "i1", type: "command_execution", command, status: "in_progress" } },
      { type: "item.completed", item: { id: "i1", type: "command_execution", command, aggregated_output: "", exit_code: 0 } },
      ...finished({ summary: "stopped it" }),
    ])
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request({ tools: ["Read", "Bash"] }))

    expect(result).toMatchObject({ kind: "finished", output: { summary: "stopped it" } })
  })

  it.each([["kill 4242 2>/dev/null"], ["kill -TERM -- 4242 >/dev/null 2>&1 || true"], ["sleep 30 & PID=$!; kill \"$PID\""]])("doesn't stop the Run for %s, a kill of a pid with its output sent away", async line => {
    const command = wrapped(line)
    const codex = fakeCodex([
      { type: "item.started", item: { id: "i1", type: "command_execution", command, status: "in_progress" } },
      ...finished({ summary: "stopped it" }),
    ])
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request({ tools: ["Read", "Bash"] }))

    expect(result).toMatchObject({ kind: "finished", output: { summary: "stopped it" } })
  })

  it.each([[String.raw`bash -lc "kill \"$PID\""`], [String.raw`/bin/zsh -lc "sleep 30 & PID=\$!; kill \"\$PID\" 2>/dev/null"`]])("reads %s as bash would, unescaping its double-quoted script", async command => {
    const codex = fakeCodex([
      { type: "item.started", item: { id: "i1", type: "command_execution", command, status: "in_progress" } },
      ...finished({ summary: "stopped it" }),
    ])
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request({ tools: ["Read", "Bash"] }))

    expect(result).toMatchObject({ kind: "finished", output: { summary: "stopped it" } })
  })

  it("lets an agent stop the process it started, though the process is gone by the time Codex reports the kill", async () => {
    const codex = fakeCodex([
      { type: "item.started", item: { id: "i1", type: "command_execution", command: wrapped("kill 4242"), status: "in_progress" } },
      { type: "item.completed", item: { id: "i1", type: "command_execution", command: wrapped("kill 4242"), aggregated_output: "", exit_code: 0 } },
      ...finished({ summary: "stopped it" }),
    ])
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request({ tools: ["Read", "Bash"] }))

    expect(result).toMatchObject({ kind: "finished", output: { summary: "stopped it" } })
  })

  it("reads extra env when a Node starts, so an identity set after the runner was made still reaches codex", async () => {
    const codex = fakeCodex(finished({ summary: "ok" }))
    const runner = new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv, extraEnv: () => commitEnv({}) })
    commitAs({ name: "acme-app[bot]", email: "1+acme-app[bot]@users.noreply.github.com" })

    await run(runner).finally(() => commitAs(undefined))

    expect(codex.calls[0]!.env).toMatchObject({ GIT_AUTHOR_NAME: "acme-app[bot]", GIT_COMMITTER_EMAIL: "1+acme-app[bot]@users.noreply.github.com" })
  })

  it("runs codex exec in the worktree and returns its structured answer, session and cost", async () => {
    const codex = fakeCodex(finished({ summary: "looks fine" }))
    const req = request({ model: "gpt-6.2-sol" })
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), req)

    expect(result).toEqual({ kind: "finished", output: { summary: "looks fine" }, sessionId: "t-1", costUsd: 3, tokens: { input: 1_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0 } })
    const args = codex.calls[0]!.args
    expect(args.slice(0, 2)).toEqual(["exec", "--json"])
    expect(args).toEqual(expect.arrayContaining(["--cd", req.cwd, "--model", "gpt-6.2-sol", "--skip-git-repo-check"]))
    expect(args.at(-1)).toContain("Review the diff")
  })

  it("hands Codex the output schema as strict mode accepts it, and drops the nulls that put in optional fields", async () => {
    const output = { type: "object", required: ["body"], properties: { body: { type: "string" }, line: { type: "integer" } } }
    const codex = fakeCodex(finished({ body: "b", line: null }))
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request({ output }))

    const args = codex.calls[0]!.args
    const sent = JSON.parse(readFileSync(args[args.indexOf("--output-schema") + 1]!, "utf8"))
    expect(sent).toEqual({ type: "object", additionalProperties: false, required: ["body", "line"], properties: { body: { type: "string" }, line: { type: ["integer", "null"] } } })
    expect(result).toMatchObject({ kind: "finished", output: { body: "b" } })
  })

  describe("a reader, limited to Read, Glob and Grep", () => {
    it("runs in Codex's read-only sandbox", async () => {
      const codex = fakeCodex(finished({ summary: "ok" }))
      await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

      expect(codex.calls[0]!.args).toEqual(expect.arrayContaining(["--sandbox", "read-only"]))
    })

    it("is stopped the moment it tries to write a file", async () => {
      const codex = fakeCodex([
        { type: "thread.started", thread_id: "t-2" },
        { type: "item.started", item: { id: "i1", type: "file_change", changes: [{ path: "src/a.ts", kind: "update" }], status: "in_progress" } },
        ...finished({ summary: "wrote it" }).slice(1),
      ])
      const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

      expect(result).toMatchObject({ kind: "failed", cause: "agent:tool_denied", sessionId: "t-2" })
      expect(result.kind === "failed" && result.reason).toContain("src/a.ts")
      expect(codex.wasKilled()).toBe(true)
    })

    it("keeps the tokens of the turns it finished before it was stopped", async () => {
      const codex = fakeCodex([
        { type: "thread.started", thread_id: "t-5" },
        { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 } },
        { type: "item.started", item: { id: "i1", type: "file_change", changes: [{ path: "src/a.ts", kind: "update" }], status: "in_progress" } },
      ])
      const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

      expect(result).toMatchObject({ kind: "failed", cause: "agent:tool_denied", tokens: { input: 60, output: 10, cacheRead: 40, cacheWrite: 0 } })
    })

    it("is stopped the moment it runs a command that isn't reading", async () => {
      const codex = fakeCodex([
        { type: "thread.started", thread_id: "t-3" },
        { type: "item.started", item: { id: "i1", type: "command_execution", command: "bash -lc 'npm install left-pad'", status: "in_progress" } },
        ...finished({ summary: "installed" }).slice(1),
      ])
      const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

      expect(result).toMatchObject({ kind: "failed", cause: "agent:tool_denied" })
      expect(result.kind === "failed" && result.reason).toContain("npm install left-pad")
      expect(codex.wasKilled()).toBe(true)
    })

    it.each([
      ["bash -lc 'rm -rf src'"], ["bash -lc 'cat a > b'"], ["bash -lc 'sed -i s/a/b/ f'"], ["bash -lc 'find . -delete'"],
      ["bash -lc 'git commit -m x'"], ["bash -lc 'ls && touch x'"], ["bash -lc 'echo $(touch x)'"],
    ])("may not run %s", async command => {
      const codex = fakeCodex([{ type: "item.started", item: { id: "i1", type: "command_execution", command } }, ...finished({ summary: "x" })])
      const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

      expect(result).toMatchObject({ kind: "failed", cause: "agent:tool_denied" })
    })

    it.each([
      [`echo "'"'x' ; rm b ; echo \\'x`], [`echo A ; rm b ; echo B`], [`sed -\\\ni s/a/b/ f`], [`cat "a$(rm b)"`],
    ])("may not run %s, wrapped the way Codex reports it", async command => {
      const codex = fakeCodex([{ type: "item.started", item: { id: "i1", type: "command_execution", command: wrapped(command) } }, ...finished({ summary: "x" })])
      const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

      expect(result).toMatchObject({ kind: "failed", cause: "agent:tool_denied" })
    })

    it.each([
      [`rg 'a;b' src`],
      [`ls docs/adr flows packages; cat docs/adr/0025*; rg -n "message|steer|store|join" GLOSSARY.md docs/adr | head -35`],
      [`rg -n 'foo$' src`],
    ])("may read with %s, wrapped the way Codex reports it, and logs the command bash runs", async command => {
      const codex = fakeCodex([
        { type: "item.completed", item: { id: "i1", type: "command_execution", command: wrapped(command), aggregated_output: "", exit_code: 0 } },
        ...finished({ summary: "read" }),
      ])
      const { result, log } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

      expect(result.kind).toBe("finished")
      expect(log).toContainEqual({ kind: "tool", id: "i1", tool: "Bash", input: command })
    })

    it("may not run a wrapped command that bash would expand before it runs", async () => {
      const codex = fakeCodex([{ type: "item.started", item: { id: "i1", type: "command_execution", command: `bash -lc "cat $(rm b)"` } }, ...finished({ summary: "x" })])
      const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

      expect(result).toMatchObject({ kind: "failed", cause: "agent:tool_denied" })
    })

    it("may read with commands such as rg, cat and git diff, which show in its log", async () => {
      const codex = fakeCodex([
        { type: "item.completed", item: { id: "i1", type: "command_execution", command: "bash -lc 'rg -n foo src | head -5'", aggregated_output: "src/a.ts:1:foo", exit_code: 0 } },
        { type: "item.completed", item: { id: "i2", type: "command_execution", command: "bash -lc 'git diff origin/main -- src && cat src/a.ts'", aggregated_output: "", exit_code: 0 } },
        ...finished({ summary: "read" }),
      ])
      const { result, log } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

      expect(result.kind).toBe("finished")
      expect(log).toContainEqual({ kind: "tool", id: "i1", tool: "Bash", input: "rg -n foo src | head -5" })
      expect(log).toContainEqual({ kind: "tool-result", id: "i1", tool: "Bash", text: "src/a.ts:1:foo", error: false })
    })

    it("gives a command's call, its repeat and its result the command's id", async () => {
      const codex = fakeCodex([
        { type: "item.started", item: { id: "i7", type: "command_execution", command: "bash -lc 'ls'" } },
        { type: "item.completed", item: { id: "i7", type: "command_execution", command: "bash -lc 'ls'", aggregated_output: "a.ts", exit_code: 0 } },
        ...finished({ summary: "read" }),
      ])
      const { log } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

      expect(log.filter(e => e.kind === "tool" || e.kind === "tool-result").map(e => [e.kind, "id" in e && e.id])).toEqual([["tool", "i7"], ["tool", "i7"], ["tool-result", "i7"]])
    })
  })

  it("writes in the workspace-write sandbox, and runs any command, when given Edit and Bash", async () => {
    const codex = fakeCodex([
      { type: "item.started", item: { id: "i1", type: "command_execution", command: "bash -lc 'pnpm test'" } },
      { type: "item.completed", item: { id: "i2", type: "file_change", changes: [{ path: "a.ts", kind: "add" }] } },
      ...finished({ summary: "built" }),
    ])
    const { result, log } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request({ tools: ["Read", "Edit", "Bash"] }))

    expect(result.kind).toBe("finished")
    expect(codex.calls[0]!.args).toEqual(expect.arrayContaining(["--sandbox", "workspace-write"]))
    expect(log).toContainEqual({ kind: "tool", tool: "Edit", input: "add a.ts" })
  })

  it("puts each skill's text in the prompt, since Codex doesn't load Claude Code skills", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-skill-"))
    writeFileSync(join(dir, "SKILL.md"), "---\nname: tdd\n---\nWrite the test first.\n")
    const codex = fakeCodex(finished({ summary: "ok" }))
    await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request({ skills: [{ name: "tdd", source: "repo", hash: "h", sdkName: "tdd", dir }] }))

    expect(codex.calls[0]!.args.at(-1)).toContain("Write the test first.")
  })

  it("resumes the session it is given, with its flags before resume as the docs require", async () => {
    const codex = fakeCodex(finished({ summary: "again" }))
    await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request({ resume: "t-1" }))

    const args = codex.calls[0]!.args
    expect(args.slice(-3, -1)).toEqual(["resume", "t-1"])
    expect(args.indexOf("--sandbox")).toBeLessThan(args.indexOf("resume"))
    expect(args.indexOf("--cd")).toBeLessThan(args.indexOf("resume"))
  })

  describe("not set up", () => {
    it("fails naming what to set, without starting Codex", async () => {
      const home = mkdtempSync(join(tmpdir(), "fl0-codex-home-"))
      const codex = fakeCodex(finished({ summary: "x" }))
      const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: { CODEX_HOME: home } }))

      expect(result).toMatchObject({ kind: "failed", cause: "agent:not_configured" })
      expect(result.kind === "failed" && result.reason).toMatch(/chatgpt\.configDir.*OPENAI_API_KEY/)
      expect(codex.calls).toEqual([])
    })

    it("counts a ChatGPT sign-in in the config folder as set up", async () => {
      const home = mkdtempSync(join(tmpdir(), "fl0-codex-home-"))
      writeFileSync(join(home, "auth.json"), "{}")
      const codex = fakeCodex(finished({ summary: "x" }))
      const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: { CODEX_HOME: home } }))

      // Signed in with a subscription, there is no per-token bill: the node costs nothing.
      expect(result).toMatchObject({ kind: "finished", costUsd: 0 })
      expect(codex.calls[0]!.env.CODEX_HOME).toBe(home)
    })

    it("counts a sign-in kept in the OS credential store as set up", async () => {
      const home = mkdtempSync(join(tmpdir(), "fl0-codex-home-"))
      writeFileSync(join(home, "config.toml"), 'model = "gpt-6.2-sol"\ncli_auth_credentials_store = "keyring"\n')
      const codex = fakeCodex(finished({ summary: "x" }))
      const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: { CODEX_HOME: home } }))

      expect(result).toMatchObject({ kind: "finished" })
    })

    it("says to install Codex when it isn't there", async () => {
      const spawn: SpawnCodex = () => { throw Object.assign(new Error("spawn codex ENOENT"), { code: "ENOENT" }) }
      const { result } = await run(new ChatGptRunner({ contained, spawn, env: apiKeyEnv }))

      expect(result).toMatchObject({ kind: "failed", cause: "agent:not_configured" })
      expect(result.kind === "failed" && result.reason).toContain("@openai/codex")
    })
  })

  it("ends on OpenAI's usage limit with the usage-limit cause", async () => {
    const codex = fakeCodex([
      { type: "thread.started", thread_id: "t-4" },
      { type: "turn.failed", error: { message: "You've hit your usage limit. Try again in 2 hours." } },
    ], { code: 1, stderr: "" })
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

    expect(result).toMatchObject({ kind: "failed", cause: "agent:usage_limit", sessionId: "t-4" })
  })

  it("fails with error_during_execution on any other error, so a retry can take it", async () => {
    const codex = fakeCodex([{ type: "error", message: "stream disconnected" }], { code: 1, stderr: "" })
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

    expect(result).toMatchObject({ kind: "failed", cause: "agent:error_during_execution", reason: expect.stringContaining("stream disconnected") })
  })

  it("fails when the answer isn't JSON", async () => {
    const codex = fakeCodex([{ type: "item.completed", item: { id: "m", type: "agent_message", text: "I could not do it" } }, { type: "turn.completed", usage: {} }])
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

    expect(result).toMatchObject({ kind: "failed", reason: "agent returned no structured output: I could not do it" })
  })

  it("sums the tokens of every turn, input net of cached, and prices the sum", async () => {
    const codex = fakeCodex([
      { type: "thread.started", thread_id: "t-1" },
      { type: "turn.completed", usage: { input_tokens: 1_000_000, cached_input_tokens: 200_000, output_tokens: 50_000 } },
      { type: "item.completed", item: { id: "i9", type: "agent_message", text: JSON.stringify({ summary: "ok" }) } },
      { type: "turn.completed", usage: { input_tokens: 500_000, cached_input_tokens: 300_000, output_tokens: 50_000 } },
    ])
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request({ model: "gpt-6.2-sol" }))

    expect(result).toMatchObject({ kind: "finished", tokens: { input: 1_000_000, output: 100_000, cacheRead: 500_000, cacheWrite: 0 } })
    // 1M fresh at $2, 0.5M cached at $0.10, 0.1M out at $10.
    expect((result as { costUsd: number }).costUsd).toBeCloseTo(3.05)
  })

  it("records tokens on a ChatGPT plan too, where the node costs nothing", async () => {
    const codex = fakeCodex(finished({ summary: "ok" }, { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 }))
    const home = mkdtempSync(join(tmpdir(), "fl0-codex-home-"))
    writeFileSync(join(home, "auth.json"), "{}")
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: { CODEX_HOME: home } }))

    expect(result).toMatchObject({ kind: "finished", costUsd: 0, tokens: { input: 6, output: 2, cacheRead: 4, cacheWrite: 0 } })
  })

  it("records no tokens when no turn reported usage", async () => {
    const codex = fakeCodex([{ type: "item.completed", item: { id: "i9", type: "agent_message", text: JSON.stringify({ summary: "ok" }) } }, { type: "turn.completed" }])
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }))

    expect(result).toMatchObject({ kind: "finished" })
    expect(result).not.toHaveProperty("tokens")
  })

  it("fails with error_max_budget_usd when the turn cost more than the node may spend", async () => {
    const codex = fakeCodex(finished({ summary: "dear" }, { input_tokens: 10_000_000, cached_input_tokens: 0, output_tokens: 0 }))
    const { result } = await run(new ChatGptRunner({ contained, spawn: codex.spawn, env: apiKeyEnv }), request({ model: "gpt-6.2-sol", budgetUsd: 2 }))

    expect(result).toMatchObject({ kind: "failed", cause: "agent:error_max_budget_usd", costUsd: 20 })
  })
})

describe("costOf", () => {
  it("prices tokens by model, cached input at its own rate", () => {
    expect(costOf("gpt-6.2-sol", { input_tokens: 1_000_000, cached_input_tokens: 400_000, output_tokens: 1_000_000 })).toBeCloseTo(0.6 * 2 + 0.4 * 0.1 + 10)
    expect(costOf("gpt-6-luna", { input_tokens: 1_000_000, cached_input_tokens: 0, output_tokens: 0 })).toBeCloseTo(0.1)
  })

  it("prices an unknown model as the default one rather than as free", () => {
    expect(costOf("gpt-next", { input_tokens: 1_000_000 })).toBe(costOf(undefined, { input_tokens: 1_000_000 }))
    expect(costOf(undefined, { input_tokens: 1_000_000 })).toBeGreaterThan(0)
  })
})

// Hits OpenAI for real: FL0_CODEX_LIVE=1 with Codex installed and signed in.
describe("containsSignals", () => {
  const hasCodex = (() => { try { execFileSync("codex", ["--version"], { stdio: "ignore" }); return true } catch { return false } })()

  it.skipIf(process.platform !== "darwin" || !hasCodex).each([["read-only"], ["workspace-write"]] as const)("finds that Codex's %s sandbox on macOS keeps a command's signals inside it", async mode => {
    expect(await containsSignals(mode, process.env)).toBe(true)
  }, 30_000)

  it("can't tell when the probe fails, and says so with Codex's stderr", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-codex-probe-"))
    const bin = join(dir, "codex")
    writeFileSync(bin, "#!/bin/sh\necho 'unexpected argument -c' >&2\nexit 2\n", { mode: 0o755 })

    expect(await containsSignals("read-only", { ...process.env, FL0_CODEX_BIN: bin })).toEqual({ failed: expect.stringContaining("unexpected argument -c") })
  })

  it.each([["rc=0", false], ["rc=1", true]] as const)("reads %s from the probe", async (line, contained) => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-codex-probe-"))
    const bin = join(dir, "codex")
    writeFileSync(bin, `#!/bin/sh\necho ${line}\n`, { mode: 0o755 })

    expect(await containsSignals("read-only", { ...process.env, FL0_CODEX_BIN: bin })).toBe(contained)
  })
})

describe.skipIf(!process.env.FL0_CODEX_LIVE)("ChatGptRunner against the real Codex", () => {
  it("a reader leaves the worktree as it was", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "fl0-codex-live-"))
    mkdirSync(join(cwd, "src"))
    const { result } = await run(new ChatGptRunner(), request({ cwd, prompt: "Create the file src/new.txt containing hi, then answer." }))

    // A reader is stopped when it tries to write, or answers without writing; either way nothing is written.
    expect(result.kind === "finished" || result.cause === "agent:tool_denied").toBe(true)
    expect(existsSync(join(cwd, "src/new.txt"))).toBe(false)
  }, 300_000)

  it("answers a schema with optional fields, as the review Nodes' is", async () => {
    const output = {
      type: "object", required: ["approved", "findings"],
      properties: { approved: { type: "boolean" }, findings: { type: "array", items: { type: "object", required: ["body"], properties: { file: { type: "string" }, line: { type: "integer" }, body: { type: "string" } } } } },
    }
    const { result } = await run(new ChatGptRunner(), request({ output, prompt: "Answer with approved true and one finding whose body is ok, with no file or line." }))

    expect(result).toMatchObject({ kind: "finished", output: { approved: true, findings: [{ body: expect.any(String) }] } })
    const finding = result.kind === "finished" ? (result.output as { findings: Record<string, unknown>[] }).findings[0]! : {}
    expect(Object.values(finding)).not.toContain(null)
  }, 300_000)
})

describe("isReadOnly", () => {
  it.each([
    `ls docs/adr flows packages; cat docs/adr/0025*; rg -n "message|steer|store|join" GLOSSARY.md docs/adr | head -35`,
    `rg 'a;b' src`,
    `grep -E "a && b" file`,
    `rg a\\;b src`,
    `rg "a\\"|b" src`,
    `rg -n 'foo$' src`,
    `grep -E '^ *$' f`,
    `rg "#|;" src`,
    `rg a#b src`,
  ])("allows %s", command => {
    expect(isReadOnly(command)).toBe(true)
  })

  it.each([
    `rg "a|b" src | python3 -`,
    `cat a; rm b`,
    `rg "a" ;rm b`,
    `cat <<EOF\ncat '\nEOF\nrm b\n'`,
    `cat <<EOF\ncat "\nEOF\nrm b\n"`,
    `sed '--in-place' 's/a/b|c/' file`,
    `sed "-i" 's/a/b|c/' file`,
    `sed -"i" s/a/b/ file`,
    `find . "-delete" -name 'a|b'`,
    `cat a & rm b`,
    `cat a\\`,
    `cat a > b`,
    "cat `x`",
    `rg "$(rm b)" src`,
    `rg "a|b src`,
    `rg 'a;b src`,
    `rg 'a\\' ; rm b`,
    `echo $'\\'' ; rm b ; '\\'`,
    `"rm" b`,
    `cat a # '\nrm b # '`,
    `cat a #; rm b`,
    `sed -\\\ni s/a/b/ f`,
    `sed "-\\\ni" s/a/b/ f`,
    `sed -i s/a/b/ f`,
    `find . -delete`,
    `git push`,
  ])("refuses %s", command => {
    expect(isReadOnly(command)).toBe(false)
  })
})
