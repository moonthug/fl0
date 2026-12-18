// Each migration is frozen as written: it reads the format it migrates from, so it imports nothing from today's schema.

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

// In order: entry i takes a Flow from format i + 1 to i + 2. Each is pure and returns a new Flow; append, never edit one that has shipped.
export const MIGRATIONS: readonly ((flow: Record<string, unknown>) => Record<string, unknown>)[] = [channelsAndPorts]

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
