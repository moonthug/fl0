import { randomUUID } from "node:crypto"
import { existsSync, readFileSync, watch } from "node:fs"
import { access, link, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { flowHash } from "@fl0/db"
import { Flow, isSubflow, validateFlow, type AdapterCatalog, type Issue, type OutputCatalog } from "@fl0/graph"
import { pausedByFailures, type FlowSwitchRead } from "./flow-switch.ts"

export type FlowEntry =
  | { id: string; file: string; ok: true; flow: Flow; warnings?: Issue[] }
  | { id: string; file: string; ok: false; issues: Issue[] }

export type SaveResult =
  | { ok: true; flow: Flow }
  | { ok: false; reason: "not found" }
  | { ok: false; reason: "invalid"; issues: Issue[] }
  | { ok: false; reason: "stale"; version: number | undefined }

// Parsed flows keep the schema's key order, so 2-space JSON of one makes each save a readable git diff.
export function formatFlow(flow: Flow): string {
  return `${JSON.stringify(flow, null, 2)}\n`
}

type TriggerNode = Extract<Flow["nodes"][number], { type: "trigger" }>

// With `adapters`, a trigger's concurrency shows even when its config leaves it to the default.
export function describeTrigger(node: TriggerNode, adapters?: AdapterCatalog): string {
  if (node.source === "manual") return "manual"
  if (node.source === "cron") return `cron ${node.cron}`

  const schema = node.adapter && node.event ? adapters?.[node.adapter]?.triggers[node.event]?.config : undefined
  const parsed = schema?.safeParse(node.config)
  const concurrency = parsed?.success ? (parsed.data as { concurrency?: unknown }).concurrency : undefined
  const shown: Record<string, unknown> = concurrency === undefined ? node.config : { ...node.config, concurrency }
  const config = Object.keys(shown).sort().map(k => `${k}=${shown[k]}`)

  return `adapter ${node.adapter} ${node.event}${config.length ? ` (${config.join(", ")})` : ""}`
}

// Why a Flow can't start a Run of its own, or undefined when it can: with no parent Run it has no workspace to work in.
export function cantRunAlone(flow: Flow): string | undefined {
  return flow.workspace.type === "inherit" ? `"${flow.id}" works in its parent's workspace, so it only runs from a subflow Node` : undefined
}

// One heading line per flow and one indented line per trigger; an invalid flow is marked, never hidden.
// switchOf, when given, shows each Flow's switch beside its id (ADR 0023), and the failed Runs if fl0 switched it off for them (ADR 0034).
export function describeFlows(entries: FlowEntry[], adapters?: AdapterCatalog, switchOf?: (id: string) => FlowSwitchRead): string[] {
  const shown = (id: string) => {
    const state = switchOf!(id)
    if (state.enabled) return "on"

    return pausedByFailures(state) ? `off — ${state.by}: ${(state.runIds ?? []).join(", ")}` : "off"
  }

  return entries.flatMap(entry => [
    // A Subflow has no switch: no trigger starts it.
    switchOf ? `${entry.id}  ${entry.ok && isSubflow(entry.flow) ? "subflow" : shown(entry.id)}` : entry.id,
    ...(entry.ok
      ? entry.flow.nodes.flatMap(n => (n.type === "trigger" ? [`  ${describeTrigger(n, adapters)}`] : []))
      : ["  ✗ not valid; see pnpm fl0 validate"]),
  ])
}

// Where fl0 watch reads its Flows, each time one may have changed; onChange calls back when a file does.
export interface FlowSource {
  list(): Promise<FlowEntry[]>
  // One Flow as it is now, read at each Run start; undefined when it is gone.
  read?(id: string): FlowEntry | undefined
  // `warn` hears when the source can't be watched and falls back to reading again on an interval.
  onChange?(changed: () => void, warn?: (line: string) => void): () => void
}

// Calls back once writes settle, after a .json file in one of the folders is written, renamed or removed; a save's .saving file is not a change yet.
// A folder that can't be watched, or whose watch ends, is read again every `pollMs` instead, and `warn` says so once.
function watchFiles(dirs: string[], wanted: (name: string) => boolean, changed: () => void, settleMs: number, warn?: (line: string) => void, pollMs = 10_000): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const polls: ReturnType<typeof setInterval>[] = []
  const poll = (dir: string, why: string) => {
    warn?.(`cannot watch ${dir} (${why}); reading it again every ${pollMs / 1000}s`)
    polls.push(setInterval(changed, pollMs))
  }
  const watchers = dirs.flatMap(dir => {
    try {
      const w = watch(dir, (_, name) => {
        if (name && !wanted(String(name))) return
        clearTimeout(timer)
        timer = setTimeout(changed, settleMs)
      })
      w.on("error", err => poll(dir, err.message))

      return [w]
    } catch (err) {
      poll(dir, (err as Error).message)

      return []
    }
  })

  return () => {
    clearTimeout(timer)
    for (const p of polls) clearInterval(p)
    for (const w of watchers) w.close()
  }
}

// Only the named files: a Flow added to their folder is not watched, and a named file deleted is dropped.
export function namedFlows(folder: FlowFolder, files: string[]): FlowSource {
  const names = new Set(files.map(f => basename(f)))

  return {
    list: async () => {
      const there = await Promise.all(files.map(f => access(f).then(() => true, () => false)))

      return Promise.all(files.filter((_, i) => there[i]).map(f => folder.load(f)))
    },
    read: id => {
      const file = files.find(f => basename(f) === `${id}.json`)

      return file && existsSync(file) ? folder.loadSync(file) : undefined
    },
    onChange: (changed, warn) => watchFiles([...new Set(files.map(f => dirname(f)))], name => names.has(name), changed, 200, warn),
  }
}

export class FlowFolder implements FlowSource {
  // Saves run one at a time, so two saves of the same version can't both pass the stale check.
  private saving: Promise<unknown> = Promise.resolve()

  // `skills` lists the skill names a flow may pin, read fresh on every load; `adapters` are what store and trigger nodes may name; `outputs` what they finish with.
  constructor(
    private readonly dir: string,
    private readonly skills?: () => string[],
    private readonly adapters?: AdapterCatalog,
    private readonly outputs?: OutputCatalog,
  ) {}

  async list(): Promise<FlowEntry[]> {
    // A fl0.yaml folder has no Flows folder until fl0 up makes one, and that is no Flows yet, not an error.
    const names = await readdir(this.dir).catch((err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? [] : Promise.reject(err)))
    const files = names.filter(f => f.endsWith(".json")).sort()

    return Promise.all(files.map(f => this.load(join(this.dir, f))))
  }

  onChange(changed: () => void, warn?: (line: string) => void, settleMs = 200, pollMs?: number): () => void {
    return watchFiles([this.dir], name => name.endsWith(".json"), changed, settleMs, warn, pollMs)
  }

  read(id: string): FlowEntry | undefined {
    const file = join(this.dir, `${id}.json`)

    return existsSync(file) ? this.loadSync(file) : undefined
  }

  async get(id: string): Promise<FlowEntry | undefined> {
    return (await this.list()).find(entry => entry.id === id)
  }

  async load(file: string): Promise<FlowEntry> {
    return this.parse(file, await readFile(file, "utf8").catch((err: Error) => err))
  }

  // The same as load, for a Run about to start that can't wait.
  loadSync(file: string): FlowEntry {
    let text: string | Error
    try {
      text = readFileSync(file, "utf8")
    } catch (err) {
      text = err as Error
    }

    return this.parse(file, text)
  }

  private parse(file: string, text: string | Error): FlowEntry {
    const id = file.split("/").pop()!.replace(/\.json$/, "")
    let json: unknown

    try {
      if (text instanceof Error) throw text
      json = JSON.parse(text)
    } catch (err) {
      return { id, file, ok: false, issues: [{ path: "", message: `not valid JSON: ${(err as Error).message}` }] }
    }

    const result = validateFlow(json, { skills: this.skills?.(), adapters: this.adapters, outputs: this.outputs, flows: this.children(json) })

    if (!result.ok) return { id, file, ok: false, issues: result.issues }

    return { id, file, ok: true, flow: result.flow, ...(result.warnings.length > 0 && { warnings: result.warnings }) }
  }

  // The Flows a Flow's subflow Nodes start, from this folder, so a subflow Node's input is checked against its child's inputs.
  private children(json: unknown): Record<string, Flow> | undefined {
    const nodes = (json as { nodes?: unknown } | null)?.nodes
    const ids = Array.isArray(nodes) ? nodes.flatMap(n => (n?.type === "subflow" && typeof n.flow === "string" && /^[a-z][a-z0-9-]*$/.test(n.flow) ? [n.flow as string] : [])) : []
    // A Flow with no subflow Node validates exactly as before, with nothing read.
    if (!ids.length) return undefined
    const flows: Record<string, Flow> = {}
    for (const id of new Set(ids)) {
      try {
        const parsed = Flow.safeParse(JSON.parse(readFileSync(join(this.dir, `${id}.json`), "utf8")))
        if (parsed.success) flows[id] = parsed.data
      } catch {
        // A child that's missing or broken is reported when it's loaded itself.
      }
    }

    return flows
  }

  // Writes the next version of a flow; `input.version` must be the version on disk, or 0 for a flow with no file yet.
  // With `expectHash`, the file's graph must also still be that one, so an edit that kept its version isn't written over.
  save(id: string, input: unknown, opts: { expectHash?: string } = {}): Promise<SaveResult> {
    const next = this.saving.then(() => this.write(id, input, opts.expectHash))
    this.saving = next.catch(() => {})

    return next
  }

  private async write(id: string, input: unknown, expectHash?: string): Promise<SaveResult> {
    // The id comes from a URL: anything but a flow id could name a file outside the folder.
    if (!/^[a-z][a-z0-9-]*$/.test(id)) return { ok: false, reason: "not found" }
    const file = join(this.dir, `${id}.json`)
    // A flow with no file yet is at version 0, as a new draft is; any other version means it was expected to exist.
    const onDisk = await this.versionOn(file)
    if (onDisk === null && (input as { version?: unknown } | null)?.version !== 0) return { ok: false, reason: "not found" }
    const current = onDisk === null ? 0 : onDisk

    const result = validateFlow(input, { skills: this.skills?.(), adapters: this.adapters, outputs: this.outputs, flows: this.children(input) })
    if (!result.ok) return { ok: false, reason: "invalid", issues: result.issues }
    if (result.flow.id !== id) return { ok: false, reason: "invalid", issues: [{ path: "id", message: `must be "${id}", the flow being saved` }] }
    if (result.flow.version !== current) return { ok: false, reason: "stale", version: current }
    if (expectHash !== undefined && (await this.hashOn(file)) !== expectHash) return { ok: false, reason: "stale", version: current }

    const flow = { ...result.flow, version: result.flow.version + 1 }
    // A rename never leaves a half-written file for a run or a watcher to read; the temporary name is this save's own.
    const saving = `${file}.${randomUUID()}.saving`
    await writeFile(saving, formatFlow(flow))
    if (current > 0) await rename(saving, file)
    else {
      // A new file is linked into place, which fails rather than replace one another process made since the check.
      try {
        await link(saving, file)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
        return { ok: false, reason: "stale", version: (await this.versionOn(file)) ?? undefined }
      } finally {
        await unlink(saving).catch(() => {})
      }
    }

    return { ok: true, flow }
  }

  // The hash of the file's graph as it stands; undefined when it doesn't read as a Flow.
  private async hashOn(file: string): Promise<string | undefined> {
    try {
      const parsed = Flow.safeParse(JSON.parse(await readFile(file, "utf8")))

      return parsed.success ? flowHash(parsed.data) : undefined
    } catch {
      return undefined
    }
  }

  // The version in the file as it stands, even an invalid one; null when there's no file, undefined when it has no version.
  private async versionOn(file: string): Promise<number | undefined | null> {
    let text: string
    try {
      text = await readFile(file, "utf8")
    } catch {
      return null
    }
    try {
      const version = (JSON.parse(text) as { version?: unknown }).version

      return typeof version === "number" ? version : undefined
    } catch {
      return undefined
    }
  }
}
