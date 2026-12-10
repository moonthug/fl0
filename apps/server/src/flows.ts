import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { validateFlow, type AdapterCatalog, type Issue, type Flow } from "@fl0/graph"

export type FlowEntry =
  | { id: string; file: string; ok: true; flow: Flow }
  | { id: string; file: string; ok: false; issues: Issue[] }

type TriggerNode = Extract<Flow["nodes"][number], { type: "trigger" }>

export function describeTrigger(node: TriggerNode): string {
  if (node.source === "manual") return "manual"
  if (node.source === "cron") return `cron ${node.cron}`

  const config = Object.keys(node.config).sort().map(k => `${k}=${node.config[k]}`)

  return `adapter ${node.adapter} ${node.event}${config.length ? ` (${config.join(", ")})` : ""}`
}

// One heading line per flow and one indented line per trigger; an invalid flow is marked, never hidden.
export function describeFlows(entries: FlowEntry[]): string[] {
  return entries.flatMap(entry => [
    entry.id,
    ...(entry.ok
      ? entry.flow.nodes.flatMap(n => (n.type === "trigger" ? [`  ${describeTrigger(n)}`] : []))
      : ["  ✗ not valid; see pnpm fl0 validate"]),
  ])
}

export class FlowFolder {
  // `skills` lists the skill names a flow may pin, read fresh on every load; `adapters` are what store and trigger nodes may name.
  constructor(
    private readonly dir: string,
    private readonly skills?: () => string[],
    private readonly adapters?: AdapterCatalog,
  ) {}

  async list(): Promise<FlowEntry[]> {
    const files = (await readdir(this.dir)).filter(f => f.endsWith(".json")).sort()

    return Promise.all(files.map(f => this.load(join(this.dir, f))))
  }

  async get(id: string): Promise<FlowEntry | undefined> {
    return (await this.list()).find(entry => entry.id === id)
  }

  async load(file: string): Promise<FlowEntry> {
    const id = file.split("/").pop()!.replace(/\.json$/, "")
    let json: unknown

    try {
      json = JSON.parse(await readFile(file, "utf8"))
    } catch (err) {
      return { id, file, ok: false, issues: [{ path: "", message: `not valid JSON: ${(err as Error).message}` }] }
    }

    const result = validateFlow(json, { skills: this.skills?.(), adapters: this.adapters })

    return result.ok ? { id, file, ok: true, flow: result.flow } : { id, file, ok: false, issues: result.issues }
  }
}
