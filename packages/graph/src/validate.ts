import jsonata from "jsonata"
import { z } from "zod"
import { Flow, type FlowEdge, type FlowNode } from "./schema.ts"
import { templateRefs } from "./templates.ts"

export type Issue = { path: string; message: string }

export type Validation =
  | { ok: true; flow: Flow }
  | { ok: false; issues: Issue[] }

// The parts of each adapter that validation reads: an Adapter from @fl0/adapters fits it.
export type AdapterCatalog = Record<string, {
  ops: Record<string, { input: z.ZodType }>
  triggers: Record<string, { config: z.ZodType }>
}>

// `skills` and `adapters` list what exists; leave them out where they can't be looked up, as in the browser.
export type ValidationContext = { skills?: readonly string[]; adapters?: AdapterCatalog }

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
    ...checkLoops(flow),
    ...checkTemplates(flow),
    ...checkBranch(flow),
    ...checkSkills(flow, context.skills),
    ...checkAdapters(flow, context.adapters),
    ...checkGuard(flow),
  ]

  return issues.length ? { ok: false, issues } : { ok: true, flow }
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
      const op = adapter.ops[node.op]
      if (!op) return [{ path: `${at}.op`, message: `${node.adapter} has no op "${node.op}"; it has: ${Object.keys(adapter.ops).join(", ")}` }]

      return checkFields(op.input, node.args, `${at}.args`, "arg")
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

function checkIds({ nodes, edges }: Flow): Issue[] {
  const dupes = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i)

  return [
    ...dupes(nodes.map(n => n.id)).map(id => ({ path: `nodes.${id}`, message: "duplicate node id" })),
    ...dupes(edges.map(e => e.id)).map(id => ({ path: `edges.${id}`, message: "duplicate edge id" })),
  ]
}

function checkEdges({ nodes, edges }: Flow): Issue[] {
  const ids = new Set(nodes.map(n => n.id))
  const issues: Issue[] = []

  for (const edge of edges) {
    if (!ids.has(edge.from)) issues.push({ path: `edges.${edge.id}.from`, message: `unknown node "${edge.from}"` })
    if (!ids.has(edge.to)) issues.push({ path: `edges.${edge.id}.to`, message: `unknown node "${edge.to}"` })
    if (edge.when) {
      try {
        jsonata(edge.when)
      } catch (err) {
        issues.push({ path: `edges.${edge.id}.when`, message: `invalid JSONata: ${(err as Error).message}` })
      }
    }
  }

  return issues
}

function checkTriggers({ nodes, edges }: Flow): Issue[] {
  const triggers = nodes.filter(n => n.type === "trigger")
  const issues: Issue[] = triggers.length ? [] : [{ path: "nodes", message: "a flow needs at least one trigger" }]

  for (const trigger of triggers) {
    if (edges.some(e => e.to === trigger.id)) {
      issues.push({ path: `nodes.${trigger.id}`, message: "a trigger cannot have incoming edges" })
    }
  }

  return issues
}

// Every cycle must be bounded: with the limited edges removed, the graph must be acyclic.
function checkLoops({ nodes, edges }: Flow): Issue[] {
  const indegree = new Map(nodes.map(n => [n.id, 0]))
  const open = edges.filter(e => e.maxTraversals === undefined && indegree.has(e.from) && indegree.has(e.to))
  for (const e of open) indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1)

  const queue = [...indegree].filter(([, d]) => d === 0).map(([id]) => id)
  let seen = 0
  while (queue.length) {
    const id = queue.shift()!
    seen++
    for (const e of open.filter(e => e.from === id)) {
      const d = indegree.get(e.to)! - 1
      indegree.set(e.to, d)
      if (d === 0) queue.push(e.to)
    }
  }

  if (seen === nodes.length) return []

  const stuck = [...indegree].filter(([, d]) => d > 0).map(([id]) => id)

  return [{ path: "edges", message: `unbounded loop through ${stuck.join(", ")}: give one edge maxTraversals` }]
}

function checkTemplates({ nodes }: Flow): Issue[] {
  const ids = new Set(nodes.map(n => n.id))
  const issues: Issue[] = []

  for (const node of nodes) {
    for (const [field, text] of templatedFields(node)) {
      for (const ref of templateRefs(text)) {
        const [root, id] = ref.split(".")
        const valid = root === "trigger" || root === "run" || (root === "nodes" && id !== undefined && ids.has(id))
        if (!valid) issues.push({ path: `nodes.${node.id}.${field}`, message: `unknown reference {{${ref}}}` })
      }
    }
  }

  return issues
}

// The branch is named before any node runs, so it can read only the trigger and the run id.
function checkBranch({ workspace }: Flow): Issue[] {
  if (workspace.type !== "worktree") return []

  return templateRefs(workspace.branch)
    .filter(ref => !ref.startsWith("trigger.") && ref !== "run.id")
    .map(ref => ({ path: "workspace.branch", message: `a branch can only use {{trigger.…}} and {{run.id}}, not {{${ref}}}` }))
}

function templatedFields(node: FlowNode): [string, string][] {
  switch (node.type) {
    case "agent": return [["prompt", node.prompt]]
    case "human": return [["question", node.question]]
    case "store": return Object.entries(node.args).map(([k, v]) => [`args.${k}`, v])
    case "script":
    case "gate": return node.cmd.map((part, i) => [`cmd.${i}`, part])
    default: return []
  }
}

export function outgoing(flow: Flow, nodeId: string): FlowEdge[] {
  return flow.edges.filter(e => e.from === nodeId)
}
