import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, readlinkSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk"

export type Verdict = { allowed: true } | { allowed: false; reason: string }

// What the check asks the machine: where a process runs, its parent, and the processes of the person's own fl0 up and fl0 watch.
export type Host = {
  cwdOf: (pid: number) => string | undefined
  parentOf: (pid: number) => number | undefined
  fl0Pids: (workspace: string) => number[]
  configFolder: (dir: string) => string | undefined
}

// Where fl0 watch records its process, beside fl0 up's server.json in a folder's .fl0.
export const WATCH_PID_FILE = "watch.pid"

const allowed: Verdict = { allowed: true }
const RULE = "Stop only processes you started, by the pid you got when you started them (`cmd & echo $!`)."
const refuse = (why: string): Verdict => ({ allowed: false, reason: `${why} ${RULE}` })
const BY_PATTERN = refuse("fl0 refuses commands that stop processes by name or pattern: they can kill the fl0 running this Run.")
const BY_PORT = refuse("fl0 refuses commands that stop processes by port or file, such as `fuser -k`: the fl0 running this Run holds a port too.")
const BY_GROUP = refuse("fl0 refuses `kill` of -1, 0 or a process group: it signals processes this Run didn't start.")
// A nested shell after a `cd` fl0 can't follow: only a command that signals nothing may run there.
const FL0_UNKNOWN_DIR = (script: string): Verdict => (/\b(fl0|kill|pkill|killall)\b/.test(script) ? refuse("fl0 can't tell which folder this shell runs in, so it refuses a command there that stops processes.") : allowed)
const FL0_OUTSIDE = refuse("fl0 refuses `fl0 down` and `fl0 stop` unless they act on a fl0 inside this Run's workspace, with its own fl0.yaml or .fl0/.env: they can stop the fl0 running this Run.")

const PREFIXES = new Set(["sudo", "env", "command", "exec", "nohup", "time", "builtin", "setsid", "nice", "stdbuf"])
// A word that starts with a redirection operator, but not a process substitution such as <(cmd).
const REDIRECTION = /^\d*(&?>>?|<<?<?|>&|<&|>\|)(?!\()/
// Shell words that come before a command inside if, for, while and until.
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "(", "{", "!"])
// Options of a prefix that take the next word as their value.
const PREFIX_VALUES = new Set(["-n", "-u", "-g"])
const TIMEOUT_VALUES = new Set(["-s", "-k"])
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"])
const PACKAGE_RUNNERS = new Set(["pnpm", "npx", "yarn", "bunx", "pnpx", "bun", "npm"])
// A runner's flags that take the next word as their value, as in `pnpm --filter @fl0/server exec …`.
const RUNNER_VALUES = new Set(["--filter", "-F", "-C", "--dir", "--prefix", "-w", "--workspace", "-p", "--package", "--cwd"])
// What a package runner puts before the command it runs: `pnpm exec`, `pnpm dlx`, `npm exec`, `bun x`.
const RUNNER_SUBCOMMANDS = new Set(["exec", "dlx", "x"])
// Commands that stop processes by name, pattern or port rather than by a pid the agent holds.
const BY_NAME = new Set(["pkill", "killall", "kill-port", "fkill", "fkill-cli"])
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"])
const XARGS_WITH_VALUE = new Set(["-n", "-I", "-P", "-L", "-s", "-d", "-E", "-a"])

// from: the folder the command starts in, the workspace unless a shell it runs has changed it. live: false checks only what the text shows, for a command already run.
// trusted: variables already known to hold a pid this shell started, for a command it runs later, such as a trap's.
export type CheckOptions = { from?: string; live?: boolean; trusted?: ReadonlySet<string> }

// Refuses a command that would signal a process this agent didn't start; runs whatever the Flow's guard policy says, as an agent shares the machine with the fl0 running it.
export function checkSignals(text: string, workspace: string, host: Partial<Host> = {}, options: CheckOptions = {}): Verdict {
  // The shell drops a backslash-newline before it reads words, so `pk\\<newline>ill` is pkill.
  const command = withoutHeredocBodies(text.replace(/\\\n/g, ""))
  const machine: Host = { cwdOf: processCwd, parentOf: processParent, fl0Pids, configFolder, ...host }
  const home = real(workspace)
  const inside = (path: string | undefined) => {
    if (path === undefined) return false
    const rel = relative(home, real(path))

    return !rel.startsWith("..") && !isAbsolute(rel)
  }
  let dir: string | undefined = options.from === undefined ? home : real(options.from)
  // Variables holding the pid of a process this command started (`PID=$!`), which kill may name as it names $! itself.
  const started = new Set<string>(options.trusted)
  // How deep in subshells each trusted variable was set: it is forgotten once that subshell closes.
  const depthOf = new Map<string, number>()
  let open = 0
  for (const { words, raw, after, depth, end } of segments(command)) {
    for (const [name, at] of depthOf) if (at > open) (started.delete(name), depthOf.delete(name))
    open = end
    // An assignment after && or ||, or in a pipeline, may not run in this shell, so it isn't trusted to hold $!.
    const sure = after !== "&&" && after !== "||" && after !== "|"
    // `pid='$!'` holds the text $!, not a pid, so only an unquoted or double-quoted $! counts.
    const holdsPid = (name: string) => new RegExp(`(^|[\\s(])${name}=("?)\\$(!|\\{!\\})\\2(?=[\\s;)]|$)`).test(raw)
    for (const word of words) {
      const assigned = word.match(/^([A-Za-z_]\w*)=(.*)$/s)
      if (!assigned) break
      if (sure && (assigned[2] === "$!" || assigned[2] === "${!}") && holdsPid(assigned[1]!)) (started.add(assigned[1]!), depthOf.set(assigned[1]!, depth))
      else started.delete(assigned[1]!)
    }
    const at = runnerCommand(words, commandStart(words))
    const head = words[at] === undefined ? "" : basename(words[at]!)
    const args = words.slice(at + 1)
    // Any other command naming the variable, such as `read PID`, `export PID=…` or `for PID in`, may change it, so it is no longer trusted unless set to $! again.
    if (head !== "kill") {
      for (const word of args) {
        const name = word.match(/^([A-Za-z_]\w*)(=|$)/s)?.[1]
        if (name === undefined || !started.has(name) && !/=\$(!|\{!\})$/.test(word)) continue
        if (sure && /^[A-Za-z_]\w*=\$(!|\{!\})$/.test(word) && holdsPid(name)) (started.add(name), depthOf.set(name, depth))
        else started.delete(name)
      }
    }
    // What $( ) and backticks run is a command of its own, run in the folder the shell is in by then.
    for (const inner of substitutions(raw)) {
      const verdict = dir === undefined ? FL0_UNKNOWN_DIR(inner) : checkSignals(inner, workspace, host, { ...options, from: dir })
      if (!verdict.allowed) return verdict
    }

    if (SHELLS.has(head)) {
      // `bash -c '<script>'` runs a script fl0 can read, so it is checked as a command of its own.
      const flag = args.findIndex(a => /^-[a-z]*c[a-z]*$/.test(a))
      const script = flag >= 0 ? args[flag + 1] : undefined
      if (script !== undefined) {
        const verdict = dir === undefined ? FL0_UNKNOWN_DIR(script) : checkSignals(script, workspace, host, { ...options, from: dir })
        if (!verdict.allowed) return verdict
      }
    } else if (head === "trap") {
      // trap's first argument is a command the shell runs later, often to clean up what the agent started.
      const rest = args[0] === "--" ? args.slice(1) : args
      if (rest[0] !== undefined && !rest[0].startsWith("-")) {
        const verdict = dir === undefined ? FL0_UNKNOWN_DIR(rest[0]) : checkSignals(rest[0], workspace, host, { ...options, from: dir, trusted: started })
        if (!verdict.allowed) return verdict
      }
    } else if (head === "eval") {
      const verdict = dir === undefined ? FL0_UNKNOWN_DIR(args.join(" ")) : checkSignals(args.join(" "), workspace, host, { ...options, from: dir })
      if (!verdict.allowed) return verdict
    } else if (head === "cd" || head === "pushd") {
      const to = args.find(a => !a.startsWith("-"))
      dir = to === undefined ? (head === "cd" ? homedir() : undefined) : dir && folderOf(dir, to)
    } else if (head === "popd") {
      dir = undefined
    } else if (BY_NAME.has(head)) {
      return BY_PATTERN
    } else if (head === "fuser" && args.some(a => a === "--kill" || /^-[A-Za-z]*k/.test(a))) {
      return BY_PORT
    } else if (head === "find") {
      // find runs the command after -exec or -execdir on each file it finds.
      for (let i = args.findIndex(a => FIND_EXEC.has(a)); i >= 0; i = args.findIndex((a, j) => j > i && FIND_EXEC.has(a))) {
        const end = args.findIndex((a, j) => j > i && (a === ";" || a === "+"))
        const verdict = checkSignals(args.slice(i + 1, end < 0 ? undefined : end).join(" "), workspace, host, { ...options, from: dir ?? home })
        if (!verdict.allowed) return verdict
      }
    } else if (head === "xargs") {
      let i = 0
      while (args[i]?.startsWith("-")) i += XARGS_WITH_VALUE.has(args[i]!) ? 2 : 1
      // xargs hands what it reads to its command, so any kill it runs, directly or in a shell's script, is fed pids fl0 can't see.
      const rest = args.slice(i)
      const cmd = runnerCommand(rest, commandStart(rest))
      const word = basename(rest[cmd] ?? "")
      if (word === "kill" || BY_NAME.has(word)) return BY_PATTERN
      if (SHELLS.has(word)) {
        const flag = rest.findIndex((a, j) => j > cmd && /^-[a-z]*c[a-z]*$/.test(a))
        const script = flag >= 0 ? rest[flag + 1] : undefined
        if (script !== undefined) {
          if (segments(script).some(s => basename(s.words[runnerCommand(s.words, commandStart(s.words))] ?? "") === "kill")) return BY_PATTERN
          const verdict = checkSignals(script, workspace, host, { ...options, from: dir ?? home })
          if (!verdict.allowed) return verdict
        }
      }
    } else if (head === "kill") {
      if (raw.includes("$(") || raw.includes("`")) return BY_PATTERN
      const verdict = checkKill(args, options.live ?? true, machine, workspace, inside, started)
      if (!verdict.allowed) return verdict
    } else {
      // fl0 takes --dir or -C on either side of its subcommand, so the subcommand is its first word that isn't an option or an option's value.
      const rest = head === "fl0" ? words.slice(at + 1) : []
      const sub = rest.find((w, j) => !w.startsWith("-") && rest[j - 1] !== "--dir" && rest[j - 1] !== "-C")
      if (sub === "down" || sub === "stop") {
        const flag = rest.findIndex(w => w === "--dir" || w === "-C" || w.startsWith("--dir="))
        const target = flag < 0 ? undefined : rest[flag]!.startsWith("--dir=") ? rest[flag]!.slice(6) : rest[flag + 1]
        const at = flag < 0 ? dir : target === undefined || dir === undefined ? undefined : folderOf(dir, target)
        // fl0 acts on the nearest folder up with its config, which from a worktree without its own can be the person's checkout.
        const folder = at === undefined ? undefined : machine.configFolder(at)
        if (folder === undefined || !inside(folder)) return FL0_OUTSIDE
        // In a person's own checkout the folder is inside the workspace, and its fl0 is the one running this Run.
        const running = pidsIn(folder).filter(isAlive).filter(pid => !belowThisFl0(pid, machine))
        if (running.length) return refuse(`fl0 refuses \`fl0 ${sub}\` here: it would stop the fl0 up or fl0 watch running from ${folder} (pid ${running.join(", ")}), which this Run didn't start.`)
      }
    }
  }

  return allowed
}

function checkKill(args: string[], live: boolean, machine: Host, workspace: string, inside: (path: string | undefined) => boolean, started: Set<string>): Verdict {
  const targets: string[] = []
  // kill takes one signal before its targets, so a second dash word such as the -1 in `kill -9 -1` is a target.
  let signal = false
  // `--` ends the options whether or not a signal came first, so `kill -TERM -- 4242` names 4242 and `kill -9 -- -123` a group.
  let ended = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (ended) targets.push(arg)
    else if (arg === "--" && targets.length === 0) ended = true
    else if (!signal && (arg === "-l" || arg === "-L")) return allowed
    else if (!signal && (arg === "-s" || arg === "-n")) (i++, (signal = true))
    else if (!signal && arg.startsWith("-") && targets.length === 0) signal = true
    else targets.push(arg)
  }

  for (const target of targets) {
    if (target === "$!" || target === "${!}" || target.startsWith("%")) continue
    const variable = target.match(/^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))$/)
    if (variable && started.has((variable[1] ?? variable[2])!)) continue
    // After the fact the sandbox has already refused a signal outside, and the variable can't be read back.
    if (target.startsWith("$") && !live) continue
    if (target.startsWith("$")) return refuse(`fl0 can't tell which process ${target} names, so it can't tell this Run started it; kill the pid itself.`)
    if (target.startsWith("-") || target === "0") return BY_GROUP
    if (!/^\d+$/.test(target)) return BY_PATTERN
    if (!live) continue
    const pid = Number(target)
    if (pid === process.pid || pid === process.ppid) return refuse(`fl0 refuses to signal pid ${pid}: it is the fl0 running this Run.`)
    if (startedByFl0(pid, machine, workspace)) return refuse(`fl0 refuses to signal pid ${pid}: it was started by fl0 up or fl0 watch, which this Run didn't start.`)
    const cwd = machine.cwdOf(pid)
    if (cwd === undefined) return refuse(`fl0 can't tell where pid ${pid} runs, so it can't tell this Run started it.`)
    if (!inside(cwd)) return refuse(`fl0 refuses to signal pid ${pid}: it runs in ${cwd}, outside this Run's workspace, so this Run didn't start it.`)
  }

  return allowed
}

// In a person's own checkout their fl0 runs from the workspace itself, so a pid is also refused when it, or a process above it, is one fl0 up or fl0 watch recorded. The walk stops at the fl0 running this agent: what is below it, the agent started.
function startedByFl0(pid: number, machine: Host, workspace: string): boolean {
  const listed = new Set(machine.fl0Pids(workspace))
  if (!listed.size) return false
  for (let at: number | undefined = pid, depth = 0; at !== undefined && at > 1 && depth < 64; at = machine.parentOf(at), depth++) {
    if (at === process.pid) return false
    if (listed.has(at)) return true
  }

  return false
}

// The folder fl0 acts on from dir: the nearest one up with a fl0.yaml or a .fl0/.env, as fl0's config finds it.
export function configFolder(dir: string): string | undefined {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, "fl0.yaml")) || existsSync(join(at, ".fl0", ".env"))) return at
    if (dirname(at) === at) return undefined
  }
}

// Where `cd <to>` leaves the shell: ~ is home, and a word the shell would expand otherwise is a folder fl0 can't tell.
function folderOf(dir: string, to: string): string | undefined {
  if (to === "~" || to.startsWith("~/")) return join(homedir(), to.slice(1))
  if (/[$`*?[{~]/.test(to)) return undefined

  return resolve(dir, to)
}

// The processes of fl0 up (.fl0/server.json) and fl0 watch (.fl0/watch.pid) in the workspace's folder or any folder above it, as a Run's worktree sits inside the checkout's .fl0.
export function fl0Pids(workspace: string): number[] {
  const pids: number[] = []
  for (let dir = resolve(workspace); ; dir = dirname(dir)) {
    pids.push(...pidsIn(dir))
    if (dirname(dir) === dir) return pids
  }
}

// The processes one folder's fl0 up and fl0 watch recorded in its .fl0.
function pidsIn(dir: string): number[] {
  const pids: number[] = []
  const server = join(dir, ".fl0", "server.json")
  const watch = join(dir, ".fl0", WATCH_PID_FILE)
  try {
    if (existsSync(server)) pids.push(...((JSON.parse(readFileSync(server, "utf8")) as { pids?: unknown }).pids as number[] ?? []).filter(Number.isInteger))
  } catch {}
  try {
    if (existsSync(watch)) pids.push(...readFileSync(watch, "utf8").split(/\s+/).filter(Boolean).map(Number).filter(Number.isInteger))
  } catch {}

  return pids
}

// EPERM means the process is there, only not ours to signal.
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)

    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM"
  }
}

// A process below the fl0 running this agent was started by this Run's agents.
function belowThisFl0(pid: number, machine: Host): boolean {
  for (let at: number | undefined = pid, depth = 0; at !== undefined && at > 1 && depth < 64; at = machine.parentOf(at), depth++) {
    if (at === process.pid) return true
  }

  return false
}

// A heredoc's body is text, not commands, so it is dropped; an unquoted one still runs its $( ), which are kept.
function withoutHeredocBodies(command: string): string {
  const out: string[] = []
  const pending: { word: string; tabs: boolean; quoted: boolean; shell: boolean }[] = []
  for (const line of command.split("\n")) {
    const doc = pending[0]
    if (doc) {
      if ((doc.tabs ? line.replace(/^\t+/, "") : line) === doc.word) pending.shift()
      // A heredoc fed to a shell is its script, so its lines are commands.
      else if (doc.shell) out.push(line)
      else if (!doc.quoted) out.push(...substitutions(line).map(inner => `: $(${inner})`))
      continue
    }
    out.push(line)
    // A `<<EOF` inside a comment starts no heredoc.
    const code = line.replace(/(^|\s)#.*$/, "$1")
    for (const m of code.matchAll(/(?<!<)<<(?!<)(-?)\s*(['"]?)([A-Za-z_][\w.-]*)\2/g)) {
      // Fed to a shell directly (`bash <<EOF`) or through a pipe (`cat <<EOF | bash`).
      const shell = /(^|[\s;&|(])(\S*\/)?(sh|bash|zsh|dash|ksh)(\s[^<]*)?$/.test(code.slice(0, m.index)) || /\|\s*((\S*\/)?(sudo|env)\s+)*(\S*\/)?(sh|bash|zsh|dash|ksh)(\s|$)/.test(code.slice(m.index))
      pending.push({ word: m[3]!, tabs: m[1] === "-", quoted: m[2] !== "", shell })
    }
  }

  return out.join("\n")
}

function processParent(pid: number): number | undefined {
  try {
    const out = execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim()

    return /^\d+$/.test(out) ? Number(out) : undefined
  } catch {
    return undefined
  }
}

// The folder a process runs in, read from the OS; undefined when it has gone or can't be read.
export function processCwd(pid: number): string | undefined {
  try {
    if (process.platform === "linux") return readlinkSync(`/proc/${pid}/cwd`)
    const out = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] })

    return out.split("\n").find(line => line.startsWith("n"))?.slice(1) || undefined
  } catch {
    return undefined
  }
}

// A PreToolUse hook that refuses such a Bash command before it runs; the refusal reaches the agent, and the Run's events, as an errored tool result.
export function signalsHook(workspace: string, host: Partial<Host> = {}): HookCallbackMatcher {
  return {
    matcher: "Bash",
    hooks: [
      async input => {
        if (input.hook_event_name !== "PreToolUse" || input.tool_name !== "Bash") return {}
        const verdict = checkSignals(String((input.tool_input as { command?: unknown } | undefined)?.command ?? ""), workspace, host)

        return verdict.allowed ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: verdict.reason } }
      },
    ],
  }
}

// macOS's /tmp is /private/tmp: compare real paths, or the path itself when it doesn't exist.
function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

// Past a package runner to the command it runs, so `pnpm exec pkill` and `npx kill-port` are read as pkill and kill-port.
function runnerCommand(words: string[], at: number): number {
  if (!PACKAGE_RUNNERS.has(basename(words[at] ?? ""))) return at
  let i = at + 1
  while (words[i]?.startsWith("-") || RUNNER_SUBCOMMANDS.has(words[i] ?? "")) i += RUNNER_VALUES.has(words[i]!) ? 2 : 1

  return words[i] === undefined ? at : i
}

// Skips what runs before the command itself: assignments, wrappers such as sudo and their flags, and a subshell's opening.
function commandStart(words: string[]): number {
  let i = 0
  while (i < words.length) {
    // `/usr/bin/env` is env, so a wrapper is known by its name, not its path.
    const word = basename(words[i]!)
    if (KEYWORDS.has(word) || /^[A-Za-z_]\w*=/.test(words[i]!)) i++
    // `case $x in a)` runs what follows its pattern.
    else if (word === "case") {
      const at = words.indexOf("in", i)
      if (at < 0) return words.length
      i = at + 1
      if (words[i] === "(") i++
      i++
    }
    // A function's body runs when it is called: `function f {`, `f() {` and `f () {` are read as their body.
    else if (word === "function") i += 2
    else if (/\($/.test(words[i]!) || words[i + 1] === "(") i++
    else if (word === "coproc") i++
    // A redirection before the command: `2>/dev/null pkill` runs pkill.
    else if (/^\d*(&?>>?|<<?<?|>&|<&)/.test(word)) i += /^\d*(&?>>?|<<?<?|>&|<&)$/.test(word) ? 2 : 1
    // `command -v pkill` only looks a name up; it runs nothing.
    else if (word === "command" && (words[i + 1] === "-v" || words[i + 1] === "-V")) return words.length
    else if (PREFIXES.has(word)) for (i++; words[i]?.startsWith("-"); i++) i += PREFIX_VALUES.has(words[i]!) ? 1 : 0
    // timeout takes a duration before the command it runs.
    else if (word === "timeout") {
      for (i++; words[i]?.startsWith("-"); i++) i += TIMEOUT_VALUES.has(words[i]!) ? 1 : 0
      i++
    } else break
  }

  return i
}

// The commands inside each outermost $( ) and backtick pair, outside single quotes.
function substitutions(command: string): string[] {
  const out: string[] = []
  // Inside double quotes a ' is a plain character, while $( ) and backticks still run.
  let double = false
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (c === '"') {
      double = !double
    } else if (c === "'" && !double) {
      const end = command.indexOf("'", i + 1)
      if (end >= 0) i = end
    } else if (c === "\\") {
      i++
    } else if (c === "`") {
      const end = command.indexOf("`", i + 1)
      out.push(command.slice(i + 1, end < 0 ? command.length : end))
      i = end < 0 ? command.length : end
    } else if ((c === "$" || (!double && (c === "<" || c === ">"))) && command[i + 1] === "(") {
      // $( ) and the process substitutions <( ) and >( ) each run a command.
      let depth = 1
      let j = i + 2
      for (; j < command.length && depth > 0; j++) {
        if (command[j] === "(") depth++
        else if (command[j] === ")") depth--
      }
      out.push(command.slice(i + 2, depth === 0 ? j - 1 : j))
      i = j - 1
    }
  }

  return out
}

// Splits a command at ; & | and newlines outside quotes and $( ), into words with their quotes taken off.
// depth: how many subshells its command runs in; end: how many are still open after it.
function segments(command: string): { words: string[]; raw: string; after: string; depth: number; end: number }[] {
  const out: { words: string[]; raw: string; after: string; depth: number; end: number }[] = []
  let words: string[] = []
  let word: string | undefined
  let raw = ""
  let depth = 0
  let backtick = false
  let quoted = false
  let redirect = false
  // A redirection (`2>/dev/null`, `>&2`, `> out`) says where output goes, not what to signal, so it and a bare operator's target are dropped.
  const endWord = () => {
    if (word !== undefined) {
      if (redirect) redirect = false
      else if (!quoted && REDIRECTION.test(word)) redirect = /^\d*(&?>>?|<<?<?|>&|<&|>\|)$/.test(word)
      else (words.push(word), (first ??= subshells))
    }
    word = undefined
    quoted = false
  }
  // The operator before the segment, so an assignment after && or || is known to be conditional.
  let after = ""
  let subshells = 0
  let first: number | undefined
  const endSegment = (next: string) => {
    endWord()
    if (words.length) out.push({ words, raw, after, depth: first ?? subshells, end: subshells })
    // A line ending in && or | carries on to the next line.
    if (words.length || !["&&", "||", "|"].includes(after)) after = next
    words = []
    raw = ""
    first = undefined
  }

  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    // The & of `2>&1` and `&>file` belongs to the redirection, not a background job.
    const inRedirect = c === "&" && (/[<>]$/.test(word ?? "") || (word === undefined && command[i + 1] === ">"))
    if (depth === 0 && !backtick && /[;&|\n]/.test(c) && !inRedirect) {
      const double = (c === "&" || c === "|") && command[i + 1] === c
      endSegment(double ? c + c : c)
      if (double) i++
      continue
    }
    raw += c
    if (inRedirect) {
      word = (word ?? "") + c
    } else if (c === "'" && depth === 0 && !backtick) {
      const end = command.indexOf("'", i + 1)
      const stop = end < 0 ? command.length : end
      quoted ||= word === undefined
      word = (word ?? "") + command.slice(i + 1, stop)
      raw += command.slice(i + 1, stop + 1)
      i = stop
    } else if (c === '"' && depth === 0 && !backtick) {
      let j = i + 1
      let text = ""
      for (; j < command.length && command[j] !== '"'; j++) text += command[j] === "\\" ? command[++j] ?? "" : command[j]
      quoted ||= word === undefined
      word = (word ?? "") + text
      raw += command.slice(i + 1, j + 1)
      i = j
    } else if (c === "\\") {
      word = (word ?? "") + (command[i + 1] ?? "")
      raw += command[i + 1] ?? ""
      i++
    } else if (/\s/.test(c) && depth === 0 && !backtick) {
      endWord()
    } else if (c === "#" && depth === 0 && !backtick && word === undefined) {
      // A comment runs to the end of its line, and its quotes are text, so `# don't` doesn't hide the next line.
      const end = command.indexOf("\n", i)
      raw = raw.slice(0, -1)
      i = (end < 0 ? command.length : end) - 1
    } else if ((c === "(" || c === "{") && depth === 0 && !backtick && word === undefined) {
      if (c === "(") subshells++
      words.push(c)
    } else if (c === ")" && depth === 0 && !backtick) {
      // A subshell's closing ) ends the word before it, so `(fl0 down)` is read as fl0 down; an unopened one ends a case pattern, which isn't a command.
      if (subshells === 0 && !words.length) word = undefined
      endWord()
      if (subshells > 0) subshells--
    } else {
      if (c === "`") backtick = !backtick
      if (c === "(" && command[i - 1] === "$") depth++
      else if (c === ")" && depth > 0) depth--
      word = (word ?? "") + c
    }
  }
  endSegment("")

  return out
}
