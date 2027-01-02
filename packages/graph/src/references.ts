import { isSwitch, portsOf, type Flow, type FlowNode } from "./schema.ts"

export type JsonSchema = Record<string, unknown>

// Each adapter's op outputs and trigger payloads as JSON Schema, so the browser can read them without the adapters or zod.
// `opInputs` and `triggerConfigs` are what a store node's args and a trigger node's config take, so the canvas can offer each key as a field.
// `icon` is the adapter's own SVG markup, so the canvas draws a new adapter without a change of its own.
export type OutputCatalog = Record<string, {
  ops: Record<string, JsonSchema>
  triggers: Record<string, JsonSchema>
  opInputs?: Record<string, JsonSchema>
  triggerConfigs?: Record<string, JsonSchema>
  icon?: { viewBox: string; body: string }
}>

// What a script or gate node finishes with: the engine's runCommand returns exactly these fields.
export const COMMAND_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    exitCode: { type: "integer", description: "the command's exit code" },
    stdout: { type: "string", description: "the tail of stdout and stderr together" },
    durationMs: { type: "integer", description: "how long the command ran" },
  },
}

// What {{run.…}} offers: the engine's TemplateData.run.
export const RUN_FIELDS: JsonSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "this Run's id" },
    branch: { type: "string", description: "the worktree's branch, when the Flow works in one" },
    failure: {
      type: "object",
      description: "why the run was stopped, once it has taken its run failure edge",
      properties: {
        reason: { type: "string", description: "what stopped the run" },
        kind: { type: "string", description: "run:budget or run:max_traversals" },
      },
    },
    undone: {
      type: "array",
      description: "the undos run once the run failed or was stopped, newest first",
      items: {
        type: "object",
        properties: {
          nodeId: { type: "string", description: "the store node whose visit was undone" },
          op: { type: "string", description: "the undo op" },
          ok: { type: "boolean", description: "whether the undo worked" },
          reason: { type: "string", description: "why it didn't, when it failed" },
        },
      },
    },
  },
}

// What every node finishes with when it fails or times out, whatever its schema says: an error edge's `output`.
export const FAILURE_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    reason: { type: "string", description: "why it failed" },
    kind: { type: "string", description: "the cause, such as script or adapter, or run:budget" },
  },
}

// The Run data a {{…}} template or a JSONata expression starts a reference at.
export const TEMPLATE_ROOTS = ["trigger", "nodes", "run"] as const
export type TemplateRoot = (typeof TEMPLATE_ROOTS)[number]

// A template may read the trigger, the run, or a node that exists; validateFlow also checks a node's field path and that it is upstream.
export function isKnownRef(ref: string, nodeIds: ReadonlySet<string>): boolean {
  const [root, id] = ref.split(".")

  return root === "trigger" || root === "run" || (root === "nodes" && id !== undefined && nodeIds.has(id))
}

// A subflow with `each` also gives its input the item and its place in the list.
export function isItemRef(ref: string): boolean {
  return ref.split(".")[0] === "item" || ref === "index"
}

// The branch is named before any node runs, so it can read only the trigger and the run id.
export function isBranchRef(ref: string): boolean {
  return ref.startsWith("trigger.") || ref === "run.id"
}

// Every node a run can have finished before `nodeId` starts: reachable backwards along edges, so a loop brings in its later nodes, and the node itself only if it loops.
export function upstreamOf(flow: Flow, nodeId: string): FlowNode[] {
  const seen = new Set<string>()
  const queue = [nodeId]
  while (queue.length) {
    const to = queue.shift()!
    for (const edge of flow.edges) {
      if (edge.to.node !== to || seen.has(edge.from.node)) continue
      seen.add(edge.from.node)
      queue.push(edge.from.node)
    }
  }

  return flow.nodes.filter(n => seen.has(n.id))
}

// The schema of what a node finishes with, where it is known: a decision's expression and a human's answer can be any value.
export function outputSchemaOf(node: FlowNode, catalog: OutputCatalog = {}): JsonSchema | undefined {
  switch (node.type) {
    case "agent": return node.output
    case "script":
    case "gate": return COMMAND_OUTPUT
    case "store": return catalog[node.adapter]?.ops[node.op]
    // A trigger node passes its payload on as its output.
    case "trigger": return triggerSchemaOf(node, catalog)
    case "decision": return isSwitch(node) ? { type: "object", properties: { choice: { enum: portsOf(node).map(p => p.id) } }, required: ["choice"] } : undefined
    default: return undefined
  }
}

export function triggerSchemaOf(node: FlowNode, catalog: OutputCatalog = {}): JsonSchema | undefined {
  if (node.type !== "trigger" || node.source !== "adapter" || !node.adapter || !node.event) return undefined

  return catalog[node.adapter]?.triggers[node.event]
}
