import { Cron } from "croner"
import jsonata from "jsonata"
import { z } from "zod"
import { Flow, inPortsOf, isFailure, isSwitch, OTHERWISE, portsOf, RUN_SOURCE, type FlowEdge, type FlowNode } from "./schema.ts"
import { FAILURE_OUTPUT, isBranchRef, isItemRef, isKnownRef, outputSchemaOf, triggerSchemaOf, upstreamOf, type JsonSchema, type OutputCatalog } from "./references.ts"
import { templateRefs, templatesOf, undoTemplatesOf } from "./templates.ts"
import { providerOf } from "./providers.ts"
import { isSubflow, manualInputs, parseTriggerInput } from "./trigger-inputs.ts"

export type Issue = { path: string; message: string }

export type Validation =
  | { ok: true; flow: Flow; warnings: Issue[] }
  | { ok: false; issues: Issue[] }

// The parts of each adapter that validation reads: an Adapter from @fl0/adapters fits it.
export type AdapterCatalog = Record<string, {
  // `effect` is what running the op again does: read, idempotent, keyed or write.
  ops: Record<string, { input: z.ZodType; effect?: string }>
  triggers: Record<string, { config: z.ZodType }>
  channels?: Record<string, { config: z.ZodType }>
}>

// The channel every server has: answers come from the canvas, and it takes no config.
export const BUILTIN_CHANNELS: Record<string, { config: z.ZodType }> = { ui: { config: z.object({}) } }

// `skills` and `adapters` list what exists; leave them out where they can't be looked up, as in the browser.
// `outputs` gives store ops' and adapter triggers' output schemas; without it, references into them aren't checked.
// `flows` gives the Flows subflow Nodes start, by id; without it, a subflow Node's input isn't checked against its child's inputs.
export type ValidationContext = { skills?: readonly string[]; adapters?: AdapterCatalog; outputs?: OutputCatalog; flows?: Readonly<Record<string, Pick<Flow, "nodes"> & Partial<Pick<Flow, "kind">>>> }

export function validateFlow(input: unknown, context: ValidationContext = {}): Validation {
  const parsed = Flow.safeParse(input)
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map(i => ({ path: i.path.join("."), message: i.message })) }
  }

  const flow = parsed.data
  const issues = [
    ...checkIds(flow),
    ...checkEdges(flow),
    ...checkTriggers(flow),
    ...checkDecisions(flow),
    ...checkLoops(flow),
    ...checkTemplates(flow, context.outputs),
    ...checkBranch(flow),
    ...checkRunTitle(flow, context.outputs),
    ...checkSkills(flow, context.skills),
    ...checkProviderTools(flow),
    ...checkAdapters(flow, context.adapters),
    ...checkChannels(flow, context.adapters),
    ...checkGuard(flow),
    ...checkEach(flow),
    ...checkSubflow(flow),
    ...subflowChildren(flow, context.flows),
    ...deadEnds(flow),
  ]

  return issues.length ? { ok: false, issues } : { ok: true, flow, warnings: [...guessedPorts(flow), ...unsafeRetries(flow, context.adapters), ...inheritWithTrigger(flow), ...subflowInputs(flow, context.flows)] }
}

// Only warns, and only when the child declares inputs, so Flows written before inputs existed stay valid; a Subflow child is checked by subflowChildren.
function subflowInputs(flow: Flow, flows?: ValidationContext["flows"]): Issue[] {
  return inputProblems(flow, flows, false)
}

// A subflow Node runs a Subflow (or, until ours are converted, a Flow with no kind) and gives a Subflow child exactly its declared inputs.
function subflowChildren(flow: Flow, flows?: ValidationContext["flows"]): Issue[] {
  if (!flows) return []
  const wrongKind = flow.nodes.flatMap((node): Issue[] => (node.type === "subflow" && Object.hasOwn(flows, node.flow) && flows[node.flow]!.kind === "flow"
    ? [{ path: `nodes.${node.id}.flow`, message: `${node.id}: ${node.flow} is a Flow, not a Subflow` }]
    : []))

  return [...wrongKind, ...inputProblems(flow, flows, true)]
}

function inputProblems({ nodes }: Flow, flows: ValidationContext["flows"], subflows: boolean): Issue[] {
  if (!flows) return []

  return nodes.flatMap((node): Issue[] => {
    if (node.type !== "subflow" || !Object.hasOwn(flows, node.flow) || isSubflow(flows[node.flow]!) !== subflows) return []
    // Without input a kind-less child gets this Run's trigger or the item, which can't be checked here; a Subflow's required inputs must be named on the Node.
    if (node.input === undefined && !subflows) return []
    // With each and no input, a Subflow gets each item, which the run checks against its inputs.
    if (node.input === undefined && node.each !== undefined) return []
    const declared = manualInputs(flows[node.flow]!)
    // A Subflow with no inputs still refuses keys it doesn't declare.
    if (!declared.length && !subflows) return []
    const given = Object.keys(node.input ?? {})

    // A subflow Node fills in no defaults, so a required key left out arrives empty even when it has one.
    return [
      ...declared.filter(i => i.required && !given.includes(i.key))
        .map(i => ({ path: `nodes.${node.id}.input`, message: `${node.id}: ${node.flow} needs input ${i.key}` })),
      ...given.filter(k => !declared.some(i => i.key === k))
        .map(k => ({ path: `nodes.${node.id}.input.${k}`, message: `${node.id}: ${node.flow} doesn't declare input ${k}` })),
    ]
  })
}

// concurrency and toleratedFailures shape how a subflow goes through its `each` list, so they mean nothing without one.
function checkEach({ nodes }: Flow): Issue[] {
  return nodes.flatMap((node): Issue[] => {
    if (node.type !== "subflow") return []
    const issues: Issue[] = []
    for (const field of ["concurrency", "toleratedFailures"] as const) {
      if (node[field] !== undefined && node.each === undefined) issues.push({ path: `nodes.${node.id}.${field}`, message: `${node.id}: ${field} only works with each` })
    }
    const tolerated = node.toleratedFailures
    if (typeof tolerated === "string" && parseInt(tolerated, 10) > 100) issues.push({ path: `nodes.${node.id}.toleratedFailures`, message: `${node.id}: toleratedFailures can't be over 100%` })

    return issues
  })
}

// Child Runs side by side in one shared workspace would overwrite each other's files; checked across the folder, since the child is another Flow.
export function subflowProblems(flows: readonly Flow[]): Issue[] {
  const byId = new Map(flows.map(f => [f.id, f]))

  return flows.flatMap(flow => flow.nodes.flatMap((node): Issue[] => {
    if (node.type !== "subflow" || (node.concurrency ?? 1) <= 1 || byId.get(node.flow)?.workspace.type !== "inherit") return []

    return [{ path: `${flow.id} nodes.${node.id}.concurrency`, message: `"${node.flow}" works in its parent's workspace, so its child Runs can't go side by side` }]
  }))
}

// The shape ADR 0031 gives a Subflow, and the fields only a Subflow may have.
function checkSubflow(flow: Flow): Issue[] {
  const issues: Issue[] = []
  if (flow.outputs && !isSubflow(flow)) issues.push({ path: "outputs", message: "only a Subflow (kind: subflow) has outputs" })
  if (flow.workspace.type === "inherit" && flow.kind === "flow") issues.push({ path: "workspace", message: "only a Subflow (kind: subflow) can work in its parent's workspace" })
  if (!isSubflow(flow)) return issues

  const triggers = flow.nodes.filter(n => n.type === "trigger")
  if (!triggers.length) issues.push({ path: "kind", message: "a Subflow needs a manual trigger" })
  triggers.forEach((t, i) => {
    if (t.source !== "manual") issues.push({ path: `nodes.${t.id}`, message: `${t.id}: a Subflow is started only by a manual trigger` })
    else if (i > 0) issues.push({ path: `nodes.${t.id}`, message: `${t.id}: a Subflow has exactly one trigger` })
  })
  for (const n of flow.nodes) if (n.type === "human") issues.push({ path: `nodes.${n.id}`, message: `${n.id}: a Subflow can't wait on a person` })

  const ids = new Set(flow.nodes.map(n => n.id))
  ;(flow.outputs ?? []).forEach((output, i) => {
    if (flow.outputs!.findIndex(o => o.key === output.key) < i) issues.push({ path: `outputs.${i}.key`, message: `output ${output.key} is declared twice` })
    for (const ref of templateRefs(output.value)) {
      if (!isKnownRef(ref, ids)) issues.push({ path: `outputs.${i}.value`, message: `output ${output.key}: unknown reference {{${ref}}}` })
    }
  })

  return issues
}

// A Flow in its parent's workspace has none when a cron or adapter trigger starts it; a subflow node starts it as if manually.
function inheritWithTrigger(flow: Flow): Issue[] {
  if (flow.workspace.type !== "inherit") return []

  return flow.nodes.flatMap(n => (n.type === "trigger" && n.source !== "manual"
    ? [{ path: `nodes.${n.id}`, message: `${n.id}: this Flow works in its parent's workspace, so it fails when its trigger starts it on its own` }]
    : []))
}

const SAFE_TO_REPEAT = new Set(["read", "idempotent", "keyed"])

// A retried store node whose op may do its side effect twice: the Flow still loads, but a timeout after the op took effect repeats it.
function unsafeRetries({ nodes }: Flow, catalog?: AdapterCatalog): Issue[] {
  if (!catalog) return []

  return nodes.flatMap((node): Issue[] => {
    if (node.type !== "store" || !node.retry || node.retry.maxAttempts < 2) return []
    const op = catalog[node.adapter]?.ops[node.op]
    if (!op || (op.effect && SAFE_TO_REPEAT.has(op.effect))) return []
    const at = { path: `nodes.${node.id}.retry` }

    return [op.effect
      ? { ...at, message: `${node.id}: retried, but ${node.adapter}.${node.op} may repeat its side effect; it isn't keyed` }
      : { ...at, message: `${node.id}: retried, but ${node.adapter}.${node.op} declares no effect` }]
  })
}

// A port the migration from format 1 guessed from a `when` that can't say which it means; the Flow still loads.
function guessedPorts(flow: Flow): Issue[] {
  return flow.edges.filter(e => e.guessed).map(e => {
    const source = flow.nodes.find(n => n.id === e.from.node)
    const ports = source ? portsOf(source).map(p => p.id) : []

    return { path: `edges.${e.id}.from.port`, message: `edge ${e.id}: port guessed as ${e.from.port}; set its port to ${ports.join(" or ")}` }
  })
}

// A node other than an End with no edge out would stop its branch without saying how it went.
export function deadEnds({ nodes, edges }: Pick<Flow, "nodes" | "edges">): Issue[] {
  return nodes
    .filter(n => n.type !== "end" && !edges.some(e => e.from.node === n.id))
    .map(n => ({ path: `nodes.${n.id}`, message: `${n.id} has nowhere to go; add an End` }))
}

// A tool the provider can't honour would be quietly dropped, so a reader limited to reading must say only what it can enforce.
function checkProviderTools({ nodes }: Flow): Issue[] {
  return nodes.flatMap(node => {
    if (node.type !== "agent") return []
    const { id, tools } = providerOf(node)
    if (tools === "any") return []

    return node.tools.filter(t => !tools.includes(t)).map(t => ({ path: `nodes.${node.id}.tools`, message: `${id} can't use tool "${t}"; it takes ${tools.join(", ")}` }))
  })
}

function checkSkills({ nodes }: Flow, known?: readonly string[]): Issue[] {
  if (!known) return []

  return nodes.flatMap(node =>
    node.type === "agent"
      ? node.skills.filter(s => !known.includes(s)).map(s => ({ path: `nodes.${node.id}.skills`, message: `unknown skill "${s}"` }))
      : [],
  )
}

function checkAdapters({ nodes }: Flow, catalog?: AdapterCatalog): Issue[] {
  if (!catalog) return []
  const known = Object.keys(catalog).join(", ")

  return nodes.flatMap((node): Issue[] => {
    const at = `nodes.${node.id}`

    if (node.type === "store") {
      const adapter = catalog[node.adapter]
      if (!adapter) return [{ path: `${at}.adapter`, message: `unknown adapter "${node.adapter}"; known: ${known}` }]
      // Own keys only, so an op named "constructor" isn't read off Object.prototype.
      const op = Object.hasOwn(adapter.ops, node.op) ? adapter.ops[node.op] : undefined
      if (!op) return [{ path: `${at}.op`, message: `${node.adapter} has no op "${node.op}"; it has: ${Object.keys(adapter.ops).join(", ")}` }]

      const issues = checkFields(op.input, node.args, `${at}.args`, "arg")
      if (!node.undo) return issues
      const undo = Object.hasOwn(adapter.ops, node.undo.op) ? adapter.ops[node.undo.op] : undefined
      if (!undo) return [...issues, { path: `${at}.undo.op`, message: `${node.adapter} has no op "${node.undo.op}"; it has: ${Object.keys(adapter.ops).join(", ")}` }]

      return [...issues, ...checkFields(undo.input, node.undo.args, `${at}.undo.args`, "arg")]
    }

    if (node.type === "trigger" && node.source === "adapter") {
      if (!node.adapter || !node.event) return [{ path: at, message: "an adapter trigger needs an adapter and an event" }]
      const adapter = catalog[node.adapter]
      if (!adapter) return [{ path: `${at}.adapter`, message: `unknown adapter "${node.adapter}"; known: ${known}` }]
      const trigger = adapter.triggers[node.event]
      if (!trigger) return [{ path: `${at}.event`, message: `${node.adapter} has no trigger "${node.event}"; it has: ${Object.keys(adapter.triggers).join(", ")}` }]

      return checkFields(trigger.config, node.config, `${at}.config`, "config")
    }

    return []
  })
}

function checkChannels({ nodes }: Flow, catalog?: AdapterCatalog): Issue[] {
  if (!catalog) return []
  const channels = Object.assign({}, BUILTIN_CHANNELS, ...Object.values(catalog).map(a => a.channels ?? {})) as Record<string, { config: z.ZodType }>
  const known = Object.keys(channels).join(", ")

  return nodes.flatMap(node => node.type !== "human" ? [] : node.channels.flatMap(({ type, ...config }, i): Issue[] => {
    const at = `nodes.${node.id}.channels.${i}`
    const channel = channels[type]
    if (!channel) return [{ path: `${at}.type`, message: `unknown channel "${type}"; known: ${known}` }]

    return checkFields(channel.config, config as Record<string, string>, at, "config")
  }))
}

// Checks the fields that are known now: templated ones can only be checked when the run renders them.
function checkFields(schema: z.ZodType, fields: Record<string, string>, path: string, noun: string): Issue[] {
  const templated = new Set(Object.keys(fields).filter(k => templateRefs(fields[k]!).length > 0))
  const literal = Object.fromEntries(Object.entries(fields).filter(([k]) => !templated.has(k)))
  const issues: Issue[] = []

  if (schema instanceof z.ZodObject) {
    const takes = Object.keys(schema.shape)
    for (const key of Object.keys(fields).filter(k => !takes.includes(k))) {
      issues.push({ path: `${path}.${key}`, message: `unknown ${noun} "${key}"; takes: ${takes.join(", ")}` })
    }
  }

  const parsed = schema.safeParse(literal)
  if (parsed.success) return issues

  for (const issue of parsed.error.issues) {
    const key = issue.path[0] === undefined ? undefined : String(issue.path[0])
    if (key !== undefined && templated.has(key)) continue
    const missing = key !== undefined && !(key in fields)
    issues.push({ path: key === undefined ? path : `${path}.${issue.path.join(".")}`, message: missing ? `missing ${noun} "${key}"` : issue.message })
  }

  return issues
}

function checkGuard({ policy }: Flow): Issue[] {
  return policy.guard.flatMap((pattern, i) => {
    try {
      new RegExp(pattern)

      return []
    } catch (err) {
      return [{ path: `policy.guard.${i}`, message: `not a valid regex: ${(err as Error).message}` }]
    }
  })
}

function checkIds({ nodes, edges, notes = [] }: Flow): Issue[] {
  const dupes = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i)

  return [
    ...dupes(nodes.map(n => n.id)).map(id => ({ path: `nodes.${id}`, message: "duplicate node id" })),
    ...dupes(edges.map(e => e.id)).map(id => ({ path: `edges.${id}`, message: "duplicate edge id" })),
    // A note may share a Node's id: they are separate lists.
    ...dupes(notes.map(n => n.id)).map(id => ({ path: `notes.${id}`, message: "duplicate note id" })),
  ]
}

function checkEdges({ nodes, edges }: Flow): Issue[] {
  const ids = new Set(nodes.map(n => n.id))
  const byId = new Map(nodes.map(n => [n.id, n]))
  const issues: Issue[] = []
  let runEdges = 0

  if (ids.has(RUN_SOURCE)) issues.push({ path: `nodes.${RUN_SOURCE}`, message: `"${RUN_SOURCE}" is reserved for the run's error edge` })

  for (const edge of edges) {
    const source = byId.get(edge.from.node)
    const target = byId.get(edge.to.node)
    if (edge.from.node === RUN_SOURCE && !ids.has(RUN_SOURCE)) {
      if (!isFailure(edge)) issues.push({ path: `edges.${edge.id}.from.port`, message: `"${RUN_SOURCE}" takes only error` })
      else if (++runEdges > 1) issues.push({ path: `edges.${edge.id}.from.node`, message: `a flow can have only one error edge from "${RUN_SOURCE}"` })
    } else if (!source) issues.push({ path: `edges.${edge.id}.from.node`, message: `unknown node "${edge.from.node}"` })
    else if (source.type === "end") issues.push({ path: `edges.${edge.id}.from.node`, message: "an End has no way out" })
    else if (!portsOf(source).some(p => p.id === edge.from.port)) {
      issues.push({ path: `edges.${edge.id}.from.port`, message: `no port "${edge.from.port}": ${isSwitch(source) ? source.id : source.type} has ports ${portsOf(source).map(p => p.id).join(", ")}` })
    }
    if (!target) issues.push({ path: `edges.${edge.id}.to.node`, message: `unknown node "${edge.to.node}"` })
    // A trigger takes no edges at all, which checkTriggers says.
    else if (target.type !== "trigger" && !inPortsOf(target).includes(edge.to.port)) {
      issues.push({ path: `edges.${edge.id}.to.port`, message: `no way in "${edge.to.port}": ${target.type} has ${inPortsOf(target).join(", ")}` })
    }
    if (edge.when) issues.push(...jsonataError(edge.when).map(message => ({ path: `edges.${edge.id}.when`, message })))
  }

  return issues
}

// Why an expression doesn't parse, or nothing when it does or is blank.
function jsonataError(text: string): string[] {
  if (!text.trim()) return []
  try {
    jsonata(text)
  } catch (err) {
    return [`invalid JSONata: ${(err as Error).message}`]
  }

  return []
}

function checkTriggers({ nodes, edges }: Flow): Issue[] {
  const triggers = nodes.filter(n => n.type === "trigger")
  const issues: Issue[] = triggers.length ? [] : [{ path: "nodes", message: "a flow needs at least one trigger" }]

  for (const trigger of triggers) {
    if (edges.some(e => e.to.node === trigger.id)) {
      issues.push({ path: `nodes.${trigger.id}`, message: "a trigger cannot have incoming edges" })
    }
    if (trigger.source === "cron") issues.push(...checkSchedule(trigger.id, trigger.cron))
    if (trigger.inputs && trigger.source !== "manual") issues.push({ path: `nodes.${trigger.id}.inputs`, message: "only a manual trigger declares inputs" })
    trigger.inputs?.forEach((input, i) => {
      if (trigger.inputs!.findIndex(other => other.key === input.key) < i) issues.push({ path: `nodes.${trigger.id}.inputs.${i}.key`, message: `input ${input.key} is declared twice` })
      // An empty default counts as none.
      const typed = input.default ? parseTriggerInput(input.default, input.type) : undefined
      if (typed && "error" in typed) issues.push({ path: `nodes.${trigger.id}.inputs.${i}.default`, message: `input ${input.key}'s default doesn't fit: ${typed.error}` })
    })
  }

  return issues
}

// A judge with no rubric has nothing to choose by, so say so here and not on its first run.
function checkDecisions({ nodes, edges }: Flow): Issue[] {
  return nodes.flatMap((n): Issue[] => {
    if (n.type !== "decision") return []
    if (n.mode === "switch") return checkSwitch(n, edges)

    return n.mode === "judge" && !n.rubric?.trim() ? [{ path: `nodes.${n.id}.rubric`, message: "a judge decision needs a rubric to choose by" }] : []
  })
}

// Every way out needs an Edge, or a Run that took it would end its branch without a word.
function checkSwitch(node: Extract<FlowNode, { type: "decision" }>, edges: FlowEdge[]): Issue[] {
  const path = `nodes.${node.id}.cases`
  const ids = (node.cases ?? []).map(c => c.id)
  if (!ids.length) return [{ path, message: "a switch needs at least one case" }]

  const twice = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))].map(id => `case "${id}" is listed twice`)
  const reserved = ids.includes(OTHERWISE) ? [`"${OTHERWISE}" is every switch's last way out; give the case another name`] : []
  const empty = node.cases!.filter(c => !c.when.trim()).map(c => `case "${c.id}" needs a condition`)
  const broken = node.cases!.flatMap(c => jsonataError(c.when).map(message => `case "${c.id}": ${message}`))
  const loose = [...new Set([...ids, OTHERWISE])].filter(id => !edges.some(e => e.from.node === node.id && e.from.port === id)).map(id => `"${id}" has no edge out`)

  return [...twice, ...reserved, ...empty, ...broken, ...loose].map(message => ({ path, message }))
}

function checkSchedule(id: string, cron: string | undefined): Issue[] {
  if (!cron?.trim()) return [{ path: `nodes.${id}.cron`, message: "a cron trigger needs a schedule, such as \"0 12 * * *\" for noon every day" }]
  try {
    new Cron(cron, { paused: true })
  } catch (err) {
    return [{ path: `nodes.${id}.cron`, message: `not a valid cron schedule: ${(err as Error).message}` }]
  }

  return []
}

// Every cycle must be bounded: with the limited edges removed, the graph must be acyclic.
// Each loop's open edges are named, since a limit on any one of them fixes it.
function checkLoops({ nodes, edges }: Flow): Issue[] {
  const ids = new Set(nodes.map(n => n.id))
  const open = edges.filter(e => e.maxTraversals === undefined && ids.has(e.from.node) && ids.has(e.to.node))
  const component = stronglyConnected(nodes.map(n => n.id), open)

  const loops = new Map<number, FlowEdge[]>()
  for (const e of open) {
    const c = component.get(e.from.node)!
    if (c !== component.get(e.to.node)) continue
    loops.set(c, [...(loops.get(c) ?? []), e])
  }

  return [...loops.values()].flatMap(loop => {
    const through = nodes.map(n => n.id).filter(id => loop.some(e => e.from.node === id || e.to.node === id))
    const message = `unbounded loop through ${through.join(", ")}: give one edge maxTraversals`

    return loop.map(e => ({ path: `edges.${e.id}`, message }))
  })
}

// The Nodes of each loop in the Flow, in the Flow's order; loops that share a Node are one.
export function loopsOf({ nodes, edges }: Pick<Flow, "nodes" | "edges">): string[][] {
  const ids = nodes.map(n => n.id)
  const known = new Set(ids)
  const inFlow = edges.filter(e => known.has(e.from.node) && known.has(e.to.node))
  const component = stronglyConnected(ids, inFlow)
  const looping = new Set(inFlow.filter(e => component.get(e.from.node) === component.get(e.to.node)).map(e => component.get(e.from.node)!))

  return [...looping].map(c => ids.filter(id => component.get(id) === c))
}

// Tarjan's algorithm: maps each node to the index of its strongly connected component.
function stronglyConnected(ids: string[], edges: FlowEdge[]): Map<string, number> {
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const component = new Map<string, number>()
  const stack: string[] = []
  let counter = 0
  let components = 0

  const visit = (id: string) => {
    index.set(id, counter)
    low.set(id, counter++)
    stack.push(id)
    for (const e of edges.filter(e => e.from.node === id)) {
      if (!index.has(e.to.node)) {
        visit(e.to.node)
        low.set(id, Math.min(low.get(id)!, low.get(e.to.node)!))
      } else if (!component.has(e.to.node)) {
        low.set(id, Math.min(low.get(id)!, index.get(e.to.node)!))
      }
    }
    if (low.get(id) !== index.get(id)) return
    let member: string
    do {
      member = stack.pop()!
      component.set(member, components)
    } while (member !== id)
    components++
  }

  for (const id of ids) if (!index.has(id)) visit(id)

  return component
}

// The node or edge an issue's path points at; an array index from a parse error is left for the caller to resolve.
export function issueTarget(path: string): { kind: "node" | "edge"; id: string } | undefined {
  const [root, id] = path.split(".")
  if (!id) return undefined
  if (root === "nodes") return { kind: "node", id }
  if (root === "edges") return { kind: "edge", id }

  return undefined
}

function checkTemplates(flow: Flow, outputs?: OutputCatalog): Issue[] {
  const ids = new Set(flow.nodes.map(n => n.id))
  const reads = referenceReader(flow, outputs)
  const issues: Issue[] = []

  for (const node of flow.nodes) {
    const perItem = node.type === "subflow" && node.each !== undefined
    // An undo runs after its node, so it may read the node's own output.
    const texts = [...Object.entries(templatesOf(node)).map(([f, t]) => [f, t, false] as const), ...Object.entries(undoTemplatesOf(node)).map(([f, t]) => [f, t, true] as const)]
    for (const [field, text, self] of texts) {
      for (const ref of templateRefs(text)) {
        const path = `nodes.${node.id}.${field}`
        if (!isKnownRef(ref, ids) && !(perItem && isItemRef(ref))) issues.push({ path, message: `unknown reference {{${ref}}}` })
        else {
          const message = reads(ref.split("."), `{{${ref}}}`, node.id, { arrays: "index", self })
          if (message) issues.push({ path, message })
        }
      }
    }
    if (node.type === "decision" && node.mode === "expr" && node.expr) issues.push(...checkJsonata(node.expr, `nodes.${node.id}.expr`, reads, node.id))
    if (node.type === "decision" && node.mode === "switch") issues.push(...(node.cases ?? []).flatMap((c, i) => checkJsonata(c.when, `nodes.${node.id}.cases.${i}.when`, reads, node.id)))
  }

  for (const edge of flow.edges) {
    const source = flow.nodes.find(n => n.id === edge.from.node)
    if (!edge.when || !source) continue
    // An edge is weighed once its source has finished, with that source's result as `output`; a failure edge's output is { reason, kind }.
    const own = isFailure(edge) ? FAILURE_OUTPUT : outputSchemaOf(source, outputs)
    issues.push(...checkJsonata(edge.when, `edges.${edge.id}.when`, reads, edge.from.node, { self: true, output: own ?? OPEN }))
  }

  return issues
}

const OPEN: JsonSchema = {}

type ReadOptions = { arrays: "index" | "map"; self?: boolean; output?: JsonSchema }
type Reader = (segments: string[], shown: string, reader: string, options: ReadOptions) => string | undefined

// Checks a reference's node is upstream of the reader and its field path is one the node's output schema declares.
function referenceReader(flow: Flow, outputs?: OutputCatalog): Reader {
  const nodes = new Map(flow.nodes.map(n => [n.id, n]))
  const upstream = new Map<string, Set<string>>()
  const all = new Set(nodes.keys())
  const afterRun = new Set(flow.edges.filter(e => e.from.node === RUN_SOURCE && !nodes.has(RUN_SOURCE)).map(e => e.to.node))
  // The run's error edge can be taken after any node has finished, so what follows it may read every node.
  const reach = (id: string) => {
    const before = upstreamOf(flow, id).map(n => n.id)

    return [id, ...before].some(n => afterRun.has(n)) ? all : new Set(before)
  }
  const upstreamOfId = (id: string) => upstream.get(id) ?? upstream.set(id, reach(id)).get(id)!
  const triggers = flow.nodes.filter(n => n.type === "trigger")
  // The payload comes from whichever trigger started the run, so a field is checked against every trigger that can reach the reader.
  const startedBy = (reader: string) => {
    const before = new Set([reader, ...upstreamOf(flow, reader).map(n => n.id)])
    const reaching = triggers.filter(t => before.has(t.id))

    return reaching.length ? reaching : triggers
  }

  return (segments, shown, reader, options) => {
    const [root, id, output, ...path] = segments
    if (root === "trigger") return missMessage(startedBy(reader).map(t => walkSchema(triggerSchemaOf(t, outputs), segments.slice(1), "trigger", options.arrays)))
    if (root === "output" && options.output) return missMessage([walkSchema(options.output, segments.slice(1), "output", options.arrays, true)])
    if (root !== "nodes" || id === undefined || output !== "output") return undefined
    const source = nodes.get(id)
    if (!source) return undefined
    if (!(options.self && id === reader) && !upstreamOfId(reader).has(id)) return `${shown} reads ${id}, which is not upstream of ${reader}, so it always renders empty`

    return missMessage([walkSchema(outputSchemaOf(source, outputs), path, `nodes.${id}.output`, options.arrays, true)])
  }
}

type Miss = { at: string; segment: string; known: string[] }

// A field is missing only when every schema it may come from leaves it out; the message lists what any of them has.
function missMessage(misses: (Miss | undefined)[]): string | undefined {
  if (!misses.length || misses.some(m => !m)) return undefined
  const [first] = misses as Miss[]
  const same = (misses as Miss[]).filter(m => m.at === first!.at && m.segment === first!.segment)
  const known = [...new Set(same.flatMap(m => m.known))]

  return `${first!.at} has no "${first!.segment}"; it has: ${known.join(", ")}`
}

// Undefined when the path may be there: the schema is unknown or open, or the path goes somewhere it can't follow.
function walkSchema(schema: JsonSchema | undefined, segments: string[], at: string, arrays: ReadOptions["arrays"], failable = false): Miss | undefined {
  let current = schema
  let path = at

  for (const [i, segment] of segments.entries()) {
    // A failed or timed-out node's output is { reason, kind }, so those two can always be read.
    if (failable && i === 0 && (segment === "reason" || segment === "kind")) return undefined
    // JSONata maps a name over an array's items; a template can only index one.
    if (current?.type === "array") {
      const index = /^\d+$/.test(segment)
      if (!index && arrays !== "map") return undefined
      current = typeof current.items === "object" ? current.items as JsonSchema : undefined
      if (index) {
        path = `${path}.${segment}`
        continue
      }
    }
    const properties = current?.properties as Record<string, JsonSchema> | undefined
    if (!current || !properties || typeof properties !== "object" || (current.additionalProperties !== undefined && current.additionalProperties !== false)) return undefined
    if (!Object.hasOwn(properties, segment)) return { at: path, segment, known: Object.keys(properties) }
    current = properties[segment]
    path = `${path}.${segment}`
  }

  return undefined
}

// Only plain name paths are checked: a variable, wildcard, filter or function may reach anything.
function checkJsonata(text: string, path: string, reads: Reader, reader: string, options: Omit<ReadOptions, "arrays"> = {}): Issue[] {
  let ast: unknown
  try {
    ast = jsonata(text).ast()
  } catch {
    // An expression that doesn't parse is reported where it is parsed.
    return []
  }

  return plainPaths(ast).flatMap(segments => {
    const message = reads(segments, segments.join("."), reader, { ...options, arrays: "map" })

    return message ? [{ path, message }] : []
  })
}

const STEP_EXTRAS = ["stages", "predicate", "group", "focus", "index", "tuple", "keepArray", "keepSingletonArray"]

function plainPaths(node: unknown): string[][] {
  if (Array.isArray(node)) return node.flatMap(plainPaths)
  if (!node || typeof node !== "object") return []
  const { type, steps } = node as { type?: string; steps?: Record<string, unknown>[] }
  if (type === "path" && Array.isArray(steps)) {
    const plain = steps.every(s => s.type === "name" && typeof s.value === "string" && !STEP_EXTRAS.some(k => k in s)) && !STEP_EXTRAS.some(k => k in (node as object))

    return plain ? [steps.map(s => s.value as string)] : []
  }

  return Object.values(node).flatMap(plainPaths)
}

function checkBranch({ workspace }: Flow): Issue[] {
  if (workspace.type !== "worktree") return []

  return (["branch", "base"] as const).flatMap(field => templateRefs(workspace[field] ?? "")
    .filter(ref => !isBranchRef(ref))
    .map(ref => ({ path: `workspace.${field}`, message: `a branch can only use {{trigger.…}} and {{run.id}}, not {{${ref}}}` })))
}

// A Run is named as it starts, so its title reads what a branch can, and a field no trigger declares would always be blank.
function checkRunTitle(flow: Flow, outputs?: OutputCatalog): Issue[] {
  const reads = referenceReader(flow, outputs)

  return templateRefs(flow.runTitle ?? "").flatMap(ref => {
    const message = isBranchRef(ref)
      ? reads(ref.split("."), `{{${ref}}}`, "", { arrays: "index" })
      : `a Run's title can only use {{trigger.…}} and {{run.id}}, not {{${ref}}}`

    return message ? [{ path: "runTitle", message }] : []
  })
}

export function outgoing(flow: Flow, nodeId: string): FlowEdge[] {
  return flow.edges.filter(e => e.from.node === nodeId)
}
