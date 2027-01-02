import { execFile, spawn as nodeSpawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import type { NodeLogEntry } from "../executor.ts"
import { cut } from "../executors/transcript.ts"
import { strictSchema, withoutNulls } from "./strict-schema.ts"
import { withWorkspaceNote } from "../workspaces/note.ts"
import { checkSignals } from "../process-signals.ts"
import { notConfigured, type AgentRunner, type RunnerRequest, type RunnerResult, type Tokens } from "./runner.ts"
import { resetIn, usageLimit } from "./usage-limit.ts"

// One running `codex exec --json`: its stdout as lines of JSON, and how it ended.
export type CodexProcess = { lines: AsyncIterable<string>; kill(): void; exited: Promise<{ code: number | null; stderr: string }> }
export type SpawnCodex = (args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => CodexProcess

export type SandboxMode = "read-only" | "workspace-write"
// Whether a command in Codex's sandbox is kept from signalling processes outside it, such as the fl0 running the Run.
// true: the sandbox keeps signals in; false: it lets them out; failed: the probe couldn't tell.
export type SignalProbe = boolean | { failed: string }
export type ContainsSignals = (mode: SandboxMode, env: NodeJS.ProcessEnv) => Promise<SignalProbe>

// env is read when a node starts, so fl0.yaml's settings applied after construction still count; extraEnv goes on top.
export type ChatGptRunnerOptions = { spawn?: SpawnCodex; contained?: ContainsSignals; env?: NodeJS.ProcessEnv; extraEnv?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>) }

export type Usage = { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number; reasoning_output_tokens?: number }

// US dollars per million tokens: OpenAI's Standard short-context API prices, read December 2026; a model not listed is priced as the default.
const PRICES: Record<string, { input: number; cached: number; output: number }> = {
  "gpt-6.3-astra": { input: 8, cached: 0.4, output: 40 },
  "gpt-6.2-sol": { input: 2, cached: 0.1, output: 10 },
  "gpt-6.1-terra": { input: 1, cached: 0.05, output: 5 },
  "gpt-6-luna": { input: 0.1, cached: 0.01, output: 0.5 },
}
const DEFAULT_MODEL = "gpt-6.2-sol"

export function costOf(model: string | undefined, usage: Usage): number {
  const price = PRICES[model ?? DEFAULT_MODEL] ?? PRICES[DEFAULT_MODEL]!
  const cached = usage.cached_input_tokens ?? 0
  const fresh = Math.max(0, (usage.input_tokens ?? 0) - cached)

  return (fresh * price.input + cached * price.cached + (usage.output_tokens ?? 0) * price.output) / 1_000_000
}

function add(a: Usage, b: Usage): Usage {
  return {
    input_tokens: (a.input_tokens ?? 0) + (b.input_tokens ?? 0),
    cached_input_tokens: (a.cached_input_tokens ?? 0) + (b.cached_input_tokens ?? 0),
    output_tokens: (a.output_tokens ?? 0) + (b.output_tokens ?? 0),
    reasoning_output_tokens: (a.reasoning_output_tokens ?? 0) + (b.reasoning_output_tokens ?? 0),
  }
}

const hasUsage = (u: Usage) => u.input_tokens !== undefined || u.output_tokens !== undefined || u.cached_input_tokens !== undefined

// Codex counts cached tokens inside input_tokens and reports no cache writes.
function tokensOf(usage: Usage): Tokens {
  const cacheRead = usage.cached_input_tokens ?? 0

  return { input: Math.max(0, (usage.input_tokens ?? 0) - cacheRead), output: usage.output_tokens ?? 0, cacheRead, cacheWrite: 0 }
}

// No tokens unless some turn reported usage, so a run without it shows — rather than 0.
const tokensFrom = (usage: Usage | undefined): Tokens | undefined => (usage && hasUsage(usage) ? tokensOf(usage) : undefined)

const SETUP = "set chatgpt.configDir in fl0.yaml to a folder signed in with `codex login`, or OPENAI_API_KEY in .fl0/.env"

// Codex keeps a login in auth.json, or in the OS credential store when config.toml says keyring or auto.
function signedIn(home: string): boolean {
  if (existsSync(join(home, "auth.json"))) return true
  const config = join(home, "config.toml")

  return existsSync(config) && /^\s*cli_auth_credentials_store\s*=\s*["'](keyring|auto)["']/m.test(readFileSync(config, "utf8"))
}

const notInstalled = notConfigured("the Codex CLI isn't installed: `npm install -g @openai/codex`, or set FL0_CODEX_BIN to it")
const isMissing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT"

// An agent node on ChatGPT, through OpenAI's Codex CLI, which edits files and runs commands in the worktree as Claude Code does.
export class ChatGptRunner implements AgentRunner {
  private readonly spawn: SpawnCodex
  private readonly contained = new Map<SandboxMode, Promise<SignalProbe>>()

  constructor(private readonly options: ChatGptRunnerOptions = {}) {
    this.spawn = options.spawn ?? spawnCodex
  }

  // Asked once per mode, as the answer is the machine's, not the Node's; a probe that couldn't tell is asked again next time.
  private containsSignals(mode: SandboxMode, env: NodeJS.ProcessEnv): Promise<SignalProbe> {
    let answer = this.contained.get(mode)
    if (!answer) {
      answer = (this.options.contained ?? containsSignals)(mode, env)
      this.contained.set(mode, answer)
      void answer.then(a => { if (typeof a === "object") this.contained.delete(mode) }, () => this.contained.delete(mode))
    }

    return answer
  }

  private async env(): Promise<NodeJS.ProcessEnv> {
    const extra = this.options.extraEnv

    return { ...(this.options.env ?? process.env), ...(typeof extra === "function" ? await extra() : extra) }
  }

  async *start(req: RunnerRequest): AsyncGenerator<NodeLogEntry, RunnerResult> {
    const own = await this.env()
    const apiKey = own.OPENAI_API_KEY || own.CODEX_API_KEY
    const home = own.CODEX_HOME || join(homedir(), ".codex")
    if (!apiKey && !signedIn(home)) return notConfigured(`ChatGPT isn't set up: ${SETUP}`)

    const tools = new Set(req.tools)
    const writes = tools.has("Edit") || tools.has("Write")
    const env: NodeJS.ProcessEnv = { ...own, CODEX_HOME: home, ...(apiKey ? { CODEX_API_KEY: apiKey } : {}) }

    // Codex runs commands itself and reports them only as they start, so only its sandbox can refuse a signal before it is sent.
    // A reader may run only commands that read, which the check on each event already limits, so only a Node with Bash needs a sandbox that contains signals (ADR 0037).
    const probe = tools.has("Bash") ? await this.containsSignals(writes ? "workspace-write" : "read-only", env) : true
    if (typeof probe === "object") {
      return { kind: "failed", reason: `agent stopped: fl0 couldn't check that Codex's sandbox keeps a command's signals inside it (${probe.failed}), so it won't start a ChatGPT Node with Bash. Check \`codex sandbox\` works, then retry.`, cause: "agent:tool_denied" }
    }
    if (!probe) {
      return { kind: "failed", reason: "agent stopped: Codex's sandbox on this machine lets a command signal processes outside it, such as the fl0 running this Run, so fl0 won't start a ChatGPT Node here. Run the Node on Claude instead.", cause: "agent:tool_denied" }
    }

    let proc: CodexProcess
    try {
      proc = this.spawn(this.args({ ...req, prompt: await withWorkspaceNote({ ...req, runsCommands: true }) }, writes), { cwd: req.cwd, env })
    } catch (err) {
      if (isMissing(err)) return notInstalled
      throw err
    }
    const stop = () => proc.kill()
    req.signal.addEventListener("abort", stop, { once: true })

    let sessionId = req.resume
    let answer: string | undefined
    let usage: Usage | undefined
    let error: string | undefined
    try {
      for await (const line of proc.lines) {
        const event = parse(line)
        if (!event) continue
        if (event.type === "thread.started") sessionId = event.thread_id
        // Each turn reports its own usage, so a resumed or multi-turn attempt adds them up.
        if (event.type === "turn.completed") usage = event.usage ? add(usage ?? {}, event.usage) : (usage ?? {})
        if (event.type === "turn.failed") error = event.error?.message ?? "the turn failed"
        if (event.type === "error") error = event.message ?? "Codex reported an error"

        const item = event.item
        if (!item) continue
        // Enforced on the event as well as by the sandbox, so a reader stops at its first attempt rather than finishing a run it shouldn't have.
        const denied = this.denied(item, tools, writes, req.cwd)
        if (denied) {
          proc.kill()

          const tokens = tokensFrom(usage)

          return { kind: "failed", reason: `agent stopped: ${denied}`, cause: "agent:tool_denied", sessionId, ...(tokens && { tokens }) }
        }
        if (event.type === "item.completed" && item.type === "agent_message") answer = item.text
        yield* entries(event.type, item)
      }
    } catch (err) {
      if (isMissing(err)) return notInstalled
      throw err
    } finally {
      req.signal.removeEventListener("abort", stop)
    }
    const { code, stderr } = await proc.exited

    // Signed in with a ChatGPT plan rather than a key, there is no per-token bill, so the node costs nothing.
    const costUsd = usage && apiKey ? costOf(req.model, usage) : 0
    const tokens = tokensFrom(usage)
    const base = { costUsd, sessionId, ...(tokens && { tokens }) }
    if (req.signal.aborted) return { kind: "failed", reason: "agent stopped: cancelled", cause: "agent:error_during_execution", ...base }
    error ??= code ? stderr.trim().slice(0, 300) || `codex exited with code ${code}` : undefined
    if (error) {
      if (/usage limit|rate limit|quota|\b429\b/i.test(error)) return { ...usageLimit(error, resetIn(error)), ...base }

      return { kind: "failed", reason: `agent stopped: ${error}`, cause: "agent:error_during_execution", ...base }
    }
    // Codex has no spending cap of its own, so the budget is checked once the turn has said what it cost.
    if (costUsd > req.budgetUsd) return { kind: "failed", reason: `agent stopped: it cost $${costUsd.toFixed(2)}, over its $${req.budgetUsd.toFixed(2)}`, cause: "agent:error_max_budget_usd", ...base }

    try {
      return { kind: "finished", output: withoutNulls(JSON.parse(answer ?? ""), req.output), ...base }
    } catch {
      const said = answer?.trim().slice(0, 300)

      return { kind: "failed", reason: said ? `agent returned no structured output: ${said}` : "agent returned no structured output", cause: "agent", ...base }
    }
  }

  private args(req: RunnerRequest, writes: boolean): string[] {
    const schemaFile = join(mkdtempSync(join(tmpdir(), "fl0-codex-")), "output.json")
    writeFileSync(schemaFile, JSON.stringify(strictSchema(req.output)))

    return [
      "exec", "--json",
      "--cd", req.cwd,
      "--skip-git-repo-check",
      // Flags go before resume, which keeps the session's own sandbox and folder otherwise.
      // The OS sandbox is the hard limit: a reader can't write a byte, nor reach the network.
      "--sandbox", writes ? "workspace-write" : "read-only",
      "--output-schema", schemaFile,
      ...(req.model ? ["--model", req.model] : []),
      ...(req.resume ? ["resume", req.resume] : []),
      withSkills(req),
    ]
  }

  private denied(item: Item, tools: Set<string>, writes: boolean, cwd: string): string | undefined {
    if (item.type === "file_change" && !writes) return `it may not write files, and tried to change ${(item.changes ?? []).map(c => c.path).join(", ")}`
    if (item.type === "command_execution") {
      // The sandbox has already refused a signal outside it; this stops the Run that tried, and names why. It reads only the text: a process the agent stopped is gone by now.
      const verdict = checkSignals(unwrap(item.command ?? "") ?? unquoted(item.command ?? ""), cwd, {}, { live: false })
      if (!verdict.allowed) return verdict.reason
    }
    if (item.type === "command_execution" && !tools.has("Bash")) {
      const command = unwrap(item.command ?? "")
      if (command === undefined || !isReadOnly(command)) return `it may only run commands that read, and tried \`${command ?? item.command}\``
    }
    if (item.type === "mcp_tool_call") return `it may not use MCP tools, and tried ${item.server ?? "?"}.${item.tool ?? "?"}`

    return undefined
  }
}

type Item = {
  id?: string
  type: string
  text?: string
  command?: string
  aggregated_output?: string
  exit_code?: number | null
  changes?: { path: string; kind: string }[]
  server?: string
  tool?: string
  query?: string
}
type Event = { type: string; thread_id?: string; usage?: Usage; error?: { message?: string }; message?: string; item?: Item }

function parse(line: string): Event | undefined {
  try {
    const event = JSON.parse(line)

    return event && typeof event.type === "string" ? event : undefined
  } catch {
    return undefined
  }
}

// Codex's items as the same log entries a Claude agent writes, under fl0's tool names.
function entries(type: string, item: Item): NodeLogEntry[] {
  if (type === "item.completed" && item.type === "agent_message" && item.text?.trim()) return [{ kind: "text", text: cut(item.text) }]
  if (type === "item.completed" && item.type === "reasoning" && item.text?.trim()) return [{ kind: "text", text: cut(item.text) }]
  if (item.type === "command_execution") {
    const id = item.id ? { id: item.id } : {}
    const input: NodeLogEntry = { kind: "tool", ...id, tool: "Bash", input: cut(unwrap(item.command ?? "") ?? item.command ?? "") }
    if (type === "item.started") return [input]
    if (type === "item.completed") return [input, { kind: "tool-result", ...id, tool: "Bash", text: cut(item.aggregated_output ?? ""), error: (item.exit_code ?? 0) !== 0 }]
  }
  if (type === "item.completed" && item.type === "file_change") return (item.changes ?? []).map(c => ({ kind: "tool", tool: "Edit", input: `${c.kind} ${c.path}` }))
  if (type === "item.completed" && item.type === "web_search") return [{ kind: "tool", tool: "WebSearch", input: cut(item.query ?? "") }]

  return []
}

// Codex runs each command as `bash -lc '<command>'`; the log and the checks want the command bash is given, or undefined when it can't be read.
function unwrap(command: string): string | undefined {
  const shell = command.match(/^(?:\/\S*\/)?(?:ba|z)?sh -l?c /)

  return shell ? word(command.slice(shell[0].length)) : command
}

// A wrapped command bash would expand, with its wrapper and outer quotes taken off, for the signal check to read.
function unquoted(command: string): string {
  const inner = command.replace(/^(?:\/\S*\/)?(?:ba|z)?sh -l?c /, "")

  if (/^'.*'$/s.test(inner)) return inner.slice(1, -1)
  // Inside double quotes bash takes the backslash off \", \$, \` and \\, so the script it runs has none.
  return /^".*"$/s.test(inner) ? inner.slice(1, -1).replace(/\\(["$`\\])/g, "$1") : inner
}

// Reads text as the single shell word bash would pass on; undefined for more than one word, or anything bash would expand.
function word(text: string): string | undefined {
  let out = ""
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === "'") {
      const end = text.indexOf("'", i + 1)
      if (end < 0) return undefined
      out += text.slice(i + 1, end)
      i = end
    } else if (c === '"') {
      for (i++; text[i] !== '"'; i++) {
        if (i >= text.length || text[i] === "$" || text[i] === "`") return undefined
        if (text[i] === "\\" && text[i + 1] === "\n") i++
        else if (text[i] === "\\" && /[\\"$`]/.test(text[i + 1] ?? "")) out += text[++i]
        else out += text[i]
      }
    } else if (c === "\\") {
      if (++i >= text.length) return undefined
      if (text[i] !== "\n") out += text[i]
    } else if (/[\s;&|<>()`$*?[{~#]/.test(c)) {
      return undefined
    } else {
      out += c
    }
  }

  return out
}

const READERS = new Set(["cat", "ls", "rg", "grep", "head", "tail", "wc", "nl", "pwd", "find", "sed", "tree", "file", "stat", "echo"])
const GIT_READERS = new Set(["log", "diff", "show", "status", "blame", "grep", "ls-files", "rev-parse"])

// A command a reader may run: each part a known reader with no redirect, substitution or flag that writes; separators inside quotes or escaped don't split it.
export function isReadOnly(command: string): boolean {
  if (/[>`]|\$\(|<\(/.test(command)) return false

  const split = parts(command)
  if (!split) return false

  return split.every(part => {
    const [name, ...words] = part.trim().split(/\s+/)
    if (!name) return true
    // Bash strips quotes and escapes before sed or find sees a flag, so `"-i"` is `-i`.
    const args = words.map(w => w.replace(/['"\\]/g, ""))
    if (name === "git") return GIT_READERS.has(args[0] ?? "")
    if (name === "sed") return !args.some(a => a.startsWith("-i") || a === "--in-place")
    if (name === "find") return !args.some(a => /^-(exec|execdir|ok|okdir|delete|fprint\w*|fls)$/.test(a))

    return READERS.has(name)
  })
}

// Splits on `&&`, `||`, `|`, `&`, `;` and new lines outside quotes and escapes, keeping quotes in each part; undefined when a quote or escape is left open, or for a line continuation, `$'…'`, a `#` comment or a `<<` heredoc, which it doesn't follow.
function parts(command: string): string[] | undefined {
  const result: string[] = []
  let current = ""
  let quote: "'" | '"' | undefined

  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote === "'") {
      current += c
      if (c === "'") quote = undefined
    } else if (c === "\\") {
      if (i + 1 >= command.length || command[i + 1] === "\n") return undefined
      current += c + command[++i]
    } else if (quote === '"') {
      current += c
      if (c === '"') quote = undefined
    } else if (c === "<" && command[i + 1] === "<") {
      return undefined
    } else if (c === "$" && command[i + 1] === "'") {
      return undefined
    } else if (c === "#" && /(^|\s)$/.test(current)) {
      return undefined
    } else if (c === "'" || c === '"') {
      current += c
      quote = c
    } else if (c === "|" || c === "&" || c === ";" || c === "\n") {
      if ((c === "|" || c === "&") && command[i + 1] === c) i++
      result.push(current)
      current = ""
    } else {
      current += c
    }
  }
  if (quote) return undefined

  return [...result, current]
}

// Codex doesn't load Claude Code skills, so each one's text goes before the task.
function withSkills(req: RunnerRequest): string {
  const texts = req.skills.flatMap(s => (s.dir ? [`<skill name="${s.name}">\n${readFileSync(join(s.dir, "SKILL.md"), "utf8").trim()}\n</skill>`] : []))
  if (!texts.length) return req.prompt

  return `Follow these skills where they apply.\n\n${texts.join("\n\n")}\n\n${req.prompt}`
}

// Runs `kill -0` of fl0's own pid inside Codex's sandbox: contained when the kill is refused, leaking when it isn't, and `failed` when the probe gave no answer.
export function containsSignals(mode: SandboxMode, env: NodeJS.ProcessEnv): Promise<SignalProbe> {
  const args = ["sandbox", "-c", `sandbox_mode="${mode}"`, "--", "/bin/sh", "-c", `kill -0 ${process.pid} 2>/dev/null; echo rc=$?`]

  return new Promise(resolve => {
    execFile(env.FL0_CODEX_BIN || "codex", args, { env, timeout: 20_000 }, (err, stdout, stderr) => {
      // No Codex at all: let the spawn report it isn't installed.
      if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") return resolve(true)
      const rc = /^rc=(\d+)/m.exec(String(stdout))?.[1]
      if (!err && rc !== undefined) return resolve(rc !== "0")
      const why = err?.killed ? "timed out after 20s" : err ? err.message.split("\n")[0]! : "no answer from the sandbox"

      resolve({ failed: [why, String(stderr).trim().slice(-500)].filter(Boolean).join(": ") })
    })
  })
}

function spawnCodex(args: string[], { cwd, env }: { cwd: string; env: NodeJS.ProcessEnv }): CodexProcess {
  const child = nodeSpawn(env.FL0_CODEX_BIN || "codex", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
  let stderr = ""
  child.stderr.on("data", chunk => { stderr += chunk })
  const spawned = new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve)
    child.once("error", reject)
  })
  const exited = new Promise<{ code: number | null; stderr: string }>(resolve => child.once("close", code => resolve({ code, stderr })))
  const lines = (async function* () {
    await spawned
    yield* createInterface({ input: child.stdout })
  })()

  return { lines, kill: () => child.kill(), exited }
}
