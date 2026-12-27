// Each migration is frozen as written: it reads the format it migrates from, so it imports nothing from today's schema.
// The shell and script migration checks its answer against scriptArgv, as the argv the engine runs today is what it must keep.
import { scriptArgv, shellQuoting, TS_FLAG, type Shell } from "./script-argv.ts"

type Raw = Record<string, unknown>
type RawEdge = Raw & { from?: unknown; on?: unknown; when?: unknown; port?: unknown }

const isObject = (input: unknown): input is Raw => typeof input === "object" && input !== null && !Array.isArray(input)

// Format 2's default port for each node type, and the run's; an End has none.
const DEFAULT_PORT: Record<string, string | undefined> = {
  trigger: "out", agent: "out", script: "out", store: "out", subflow: "out", gate: "pass", decision: "yes", human: "answered", end: undefined,
}
const RUN_SOURCE = "run"
const RUN_PORT = "error"

// The ways a format 1 `when` said which way a decision or gate went; spacing may vary only where JSONata allows it.
const NO_WHEN = /^\s*(?:output\s*=\s*false|not\s+output|\$not\s*\(\s*output\s*\))\s*$/
// `output != true` also reads as no, the complement of the yes test, so fl0-pr-merge's go-no isn't a guess.
const UPGRADE_NO_WHEN = /^\s*output\s*!=\s*true\s*$/
const YES_WHEN = /^\s*output\s*=\s*true\s*$/
const PASS_WHEN = /^\s*output\.exitCode\s*=\s*0\s*$/
const FAIL_WHEN = /^\s*output\.exitCode\s*!=\s*0\s*$/

// The `when` each port of a decision or gate takes as given; `output != true` isn't here, as it is not $boolean's false.
const REDUNDANT_WHEN: Record<string, Record<string, RegExp>> = {
  decision: { yes: YES_WHEN, no: NO_WHEN },
  gate: { pass: PASS_WHEN, fail: FAIL_WHEN },
}

// A human node named one channel in `channel` before it took several; it reads as a list of that one.
function channelToChannels(input: unknown): unknown {
  if (!isObject(input)) return input
  const { channel, ...rest } = input
  if (rest.type !== "human" || channel === undefined || "channels" in rest) return input

  return { ...rest, channels: [{ type: channel }] }
}

const OLD_ON: Record<string, string> = { timeout: "timeout", error: "failure" }

// An edge said what it leaves on with `on` and its `when` before ports (ADR 0009); this names the port.
function onToPort(input: unknown, type: unknown): unknown {
  if (!isObject(input)) return input
  const edge = input as RawEdge
  const { on, ...rest } = edge
  // An old `on` that says what the port does is dropped; one that disagrees is left for the schema to refuse.
  if (edge.port !== undefined) return on === undefined || on === "success" || (typeof edge.port === "string" && on === OLD_ON[edge.port]) ? rest : input
  const when = typeof edge.when === "string" ? edge.when : undefined

  // A node's failure edge is left for validation to refuse.
  if (on === "failure" && edge.from !== RUN_SOURCE) return input
  if (on === "failure") return { ...rest, port: RUN_PORT }
  if (on === "timeout") return { ...rest, port: "timeout" }
  if (type === "decision") {
    if (when === undefined || YES_WHEN.test(when)) return { ...rest, port: "yes" }
    if (NO_WHEN.test(when) || UPGRADE_NO_WHEN.test(when)) return { ...rest, port: "no" }

    return { ...rest, port: "yes", guessed: true }
  }
  // A gate edge with no `when` was taken on pass and fail alike, so it stays on the default port unmarked.
  if (type === "gate" && when !== undefined) {
    if (PASS_WHEN.test(when)) return { ...rest, port: "pass" }
    if (FAIL_WHEN.test(when)) return { ...rest, port: "fail" }

    return { ...rest, port: "pass", guessed: true }
  }
  if (edge.from === RUN_SOURCE) return { ...rest, port: RUN_PORT }
  // An unknown source has no ports to choose from, and an End has none to take; validation names both.
  const port = typeof type === "string" ? DEFAULT_PORT[type] : undefined

  return port === undefined ? rest : { ...rest, port }
}

// The engine follows ports, so a `when` that only restates the port is dropped; any other `when` is kept as an extra condition.
function dropRedundantWhen(input: unknown, type: unknown): unknown {
  if (!isObject(input)) return input
  const { when, ...rest } = input as RawEdge
  const test = typeof rest.port === "string" && typeof type === "string" ? REDUNDANT_WHEN[type]?.[rest.port] : undefined

  return typeof when === "string" && test?.test(when) ? rest : input
}

// Format 1 to 2: a human node's `channel` becomes `channels`, and every edge names its port.
function channelsAndPorts(flow: Raw): Raw {
  const nodes = Array.isArray(flow.nodes) ? flow.nodes.map(channelToChannels) : flow.nodes
  if (!Array.isArray(nodes) || !Array.isArray(flow.edges)) return { ...flow, nodes }
  const types = new Map(nodes.map(n => [(n as Raw | null)?.id, (n as Raw | null)?.type]))
  const typeOf = (edge: unknown) => types.get((edge as RawEdge | null)?.from)

  return { ...flow, nodes, edges: flow.edges.map(e => dropRedundantWhen(onToPort(e, typeOf(e)), typeOf(e))) }
}

const ONE_REF = /^\{\{\s*([^}]+?)\s*\}\}$/
// Positional uses sh can't swap one for one: every argument, the count, shifting, two-digit numbers and ${n…} with an operator.
const UNREADABLE_SH = /\$[@*#]|\$\{[@*#]|\bshift\b|\$\d\d|\$\{\d+[^}\d]|\$\{\d\d/
const SH_REF = /\$\{(\d)\}|\$(\d)/g
const NODE_REF = /process\.argv\[(\d)\]/g

type Read = { shell: Shell; script: string }

// Reads an old script or gate cmd back as a shell and script only when the result runs the same argv; anything else is null and stays cmd.
export function readCommand(cmd: unknown): Read | null {
  if (!Array.isArray(cmd) || !cmd.every(part => typeof part === "string")) return null
  // A ts argv is a node one with the type-stripping flag after the program.
  const parts = cmd as string[]
  const ts = parts[0] === "node" && parts[1] === TS_FLAG
  const read = readUntyped(ts ? ["node", ...parts.slice(2)] : parts)

  return read && ts ? { ...read, shell: "ts" } : read
}

function readUntyped(cmd: string[]): Read | null {
  const [program, flag, script, ...rest] = cmd
  if (script === undefined || script.includes("{{")) return null
  const node = program === "node"
  if (node ? flag !== "-e" : (program !== "sh" && program !== "bash") || flag !== "-c") return null
  // sh's $0 must be the shell's own name, as scriptArgv passes it.
  if (!node && rest.length > 0 && rest[0] !== program) return null
  const values = node ? rest : rest.slice(1)
  if (!values.every(v => ONE_REF.test(v))) return null
  if (node ? (script.match(/process\.argv/g)?.length ?? 0) !== (script.match(NODE_REF)?.length ?? 0) : UNREADABLE_SH.test(script)) return null

  const quoting = node ? [] : shellQuoting(script)
  const used = new Set<number>()
  let bad = false
  const rewritten = script.replace(node ? NODE_REF : SH_REF, (match, a: string | undefined, b: string | undefined, offset: number) => {
    const n = Number(a ?? b)
    if (n === 0) return match
    if (n > values.length) bad = true
    used.add(n)
    if (node) return values[n - 1] ?? match
    // Only inside double quotes does a $n stay one word; bare it splits, and in single quotes it's text.
    if (quoting[offset] !== "double") bad = true

    return values[n - 1] ?? match
  })
  if (bad || used.size !== values.length) return null
  // A "$n" that is the whole quoted word reads as {{ref}} alone, which scriptArgv quotes back.
  const unquoted = node ? rewritten : rewritten.replace(/"(\{\{\s*[^}]+?\s*\}\})"/g, (m, ref: string, offset: number) => (values.includes(ref) && quotedWordAt(rewritten, offset) ? ref : m))
  const read = { shell: program as Shell, script: unquoted }

  return sameArgv(scriptArgv(read.shell, read.script), cmd) ? read : null
}

// Whether the quote at `offset` opens a double-quoted string rather than closing one.
function quotedWordAt(text: string, offset: number): boolean {
  const quoting = shellQuoting(text)

  return quoting[offset] === "double" && (offset === 0 || quoting[offset - 1] !== "double")
}

// The same argv, but for which number each value takes.
function sameArgv(next: string[], old: string[]): boolean {
  const node = old[0] === "node"
  const values = node ? old.slice(3) : old.slice(4)
  const order: number[] = []
  const script = old[2]!.replace(node ? NODE_REF : SH_REF, (match, a: string | undefined, b: string | undefined) => {
    const n = Number(a ?? b)
    if (n === 0) return match
    if (!order.includes(n)) order.push(n)

    return match.replace(String(n), String(order.indexOf(n) + 1))
  })
  const expected = [old[0]!, old[1]!, script, ...(node || values.length === 0 ? [] : [old[0]!]), ...order.map(n => values[n - 1]!)]

  return next.length === expected.length && next.every((part, i) => part === expected[i])
}

// Format 2 to 3: a script or gate node's sh, bash or node cmd becomes a shell and a script with {{…}} in place of its $n, where that runs the same argv.
function cmdToScript(flow: Raw): Raw {
  if (!Array.isArray(flow.nodes)) return flow

  return {
    ...flow,
    nodes: flow.nodes.map(node => {
      if (!isObject(node) || (node.type !== "script" && node.type !== "gate") || "shell" in node || "script" in node) return node
      const read = readCommand(node.cmd)
      // ts came after this migration shipped, so a ts cmd stays cmd as it always did.
      if (!read || read.shell === "ts") return node

      return Object.fromEntries(Object.entries(node).flatMap(([key, value]) => (key === "cmd" ? [["shell", read.shell], ["script", read.script]] : [[key, value]])))
    }),
  }
}

// In order: entry i takes a Flow from format i + 1 to i + 2. Each is pure and returns a new Flow; append, never edit one that has shipped.
export const MIGRATIONS: readonly ((flow: Record<string, unknown>) => Record<string, unknown>)[] = [channelsAndPorts, cmdToScript]

// The format this fl0 writes. A Flow with no `format` is format 1.
export const FLOW_FORMAT = MIGRATIONS.length + 1

export type Migrated = { ok: true; flow: unknown } | { ok: false; message: string }

// Brings a Flow as stored up to the current format, before validation; one from a newer fl0 is refused rather than misread.
export function migrateFlow(input: unknown): Migrated {
  if (!isObject(input)) return { ok: true, flow: input }
  const format = input.format ?? 1
  // A format that isn't a positive whole number is left for the schema to report.
  if (typeof format !== "number" || !Number.isInteger(format) || format < 1) return { ok: true, flow: input }
  if (format > FLOW_FORMAT) return { ok: false, message: `this Flow is in format ${format}, newer than this fl0 knows (${FLOW_FORMAT}): update fl0` }
  if (format === FLOW_FORMAT) return { ok: true, flow: input }

  return { ok: true, flow: { ...MIGRATIONS.slice(format - 1).reduce((flow, migrate) => migrate(flow), input), format: FLOW_FORMAT } }
}
