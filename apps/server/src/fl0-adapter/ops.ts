import type { OpDef } from "@fl0/adapters"
import type { RunSummary } from "@fl0/db"
import { diffFlows, fieldHelp } from "@fl0/graph"
import { z } from "zod"
import { formatFlowDiff, shortHash } from "../flow-diff.ts"
import { historyOf } from "../flow-history.ts"
import { readFlowStats } from "../flow-stats.ts"
import { resolveRun } from "../limits.ts"
import { nodeLines, nodeOutput } from "../logs.ts"
import { maskDeep, maskSecrets } from "../mask.ts"
import { retryRun } from "../retry.ts"
import { SMALL_SAMPLE, scorecardOf, type PrOutcome } from "../scorecard.ts"
import type { FlowLoader, HumanWaits } from "../waiting.ts"
import { namesIn, redactor, redactorFor } from "./redact.ts"
import { FINISHED, Run, STATUSES, askedBy, graphOf, runShower, type Fl0Sources } from "./runs.ts"
import { Stats } from "./stats.ts"
import { statusList } from "./triggers.ts"

const DAY_MS = 24 * 60 * 60 * 1000
// How many of a Flow's finished Runs lastOutputs looks back through for one that reached its first named Node.
const MAX_LOOKBACK = 200

// What drives a retried Run on: the waits of a process that outlives the Run that asked, and how it finds a Run's Flow.
export type Retrier = { waits: HumanWaits; load: FlowLoader }

export type OpDeps = {
  sources: () => Fl0Sources
  prState: (url: string) => Promise<PrOutcome | undefined>
  secrets: () => readonly string[]
  retrier: () => Retrier | undefined
  now: () => number
}

const op = <I extends z.ZodType, O extends z.ZodType>(def: OpDef<I, O>) => def

const RunRef = z.string().min(1).meta(fieldHelp(["The Run's id, or its first 8 characters or more, such as `{{trigger.run.id}}`."], ["{{trigger.run.id}}"]))
const FlowRef = z.string().min(1).meta(fieldHelp(["The Flow's id, such as `bug-to-pr` or `{{trigger.run.flow}}`."], ["bug-to-pr"]))
const Flag = z.union([z.boolean(), z.stringbool()])
const Version = z.coerce.number().int().nonnegative()

const Spread = z.object({ median: z.number(), p90: z.number() })
const Counts = z.object({ succeeded: z.number(), failed: z.number(), stuck: z.number(), stopped: z.number() })

const Node = z.object({
  id: z.string(),
  type: z.string(),
  status: z.enum(["running", "finished", "failed", "waiting"]),
  costUsd: z.number(),
  attempts: z.number().int().describe("How many times it started, retries and later visits included."),
  durationSec: z.number().optional().describe("How long its last attempt took."),
  port: z.string().optional().describe("The Port it left on, such as `fail` for a gate that didn't pass."),
  reason: z.string().optional().describe("Why it failed or timed out."),
  output: z.string().optional().describe("The end of the output of a Node that failed, or of a gate that didn't pass."),
  truncated: z.boolean().optional().describe("Set when the output was longer."),
})

function runOf({ log }: Fl0Sources, ref: string): RunSummary {
  const found = resolveRun(log, ref)
  if (found.kind === "unknown") throw new Error(`fl0: no Run ${ref}`)
  if (found.kind === "ambiguous") throw new Error(`fl0: ${ref} names more than one Run: ${found.matches.join(", ")}`)

  return found.run
}

// The Flow whose store Node asked, as a change it made is recorded; never a person.
const askingFlow = ({ log }: Pick<Fl0Sources, "log">, key: string) => `Flow ${log.run(askedBy(key))?.flowId ?? "unknown"}`

// The end of the text, where a failure usually says why.
const tail = (text: string, max: number) => (text.length > max ? { output: text.slice(-max), truncated: true } : { output: text })

export function fl0Ops({ sources, prState, secrets, retrier, now }: OpDeps) {
  return {
    listRuns: op({
      effect: "read",
      input: z.object({
        flow: z.string().min(1).optional().meta(fieldHelp(["Only Runs of this Flow, by id, such as `bug-to-pr`. Left out, every Flow."], ["bug-to-pr"])),
        status: statusList(STATUSES).optional().meta(fieldHelp(["Only Runs that stand so, separated by commas: `succeeded`, `failed`, `stuck`, `stopped`, `running` or `waiting`. Left out, any."], ["failed,stuck"])),
        version: Version.optional().meta(fieldHelp(["Only Runs of this version of the Flow, such as `4`. Left out, every version."], [4])),
        days: z.coerce.number().positive().optional().meta(fieldHelp(["Only Runs that started in the last so many days, such as `7`. Left out, any time."], [7])),
        limit: z.coerce.number().int().positive().max(500).default(50).meta(fieldHelp(["The most Runs to list, newest first, up to 500. Defaults to `50`."])),
      }),
      output: z.object({ runs: z.array(Run), more: z.boolean().describe("Whether older Runs matched too.") }),
      run: async ({ flow, status, version, days, limit }) => {
        const { log, versions } = sources()
        const { items, next } = log.runsPage({
          ...(flow !== undefined && { flowId: flow }),
          ...(status?.length && { status }),
          ...(version !== undefined && { flowVersion: version }),
          ...(days !== undefined && { since: now() - days * DAY_MS }),
        }, { limit })

        return { runs: items.map(runShower({ log, versions })), more: next !== undefined }
      },
    }),

    lastOutputs: op({
      effect: "read",
      input: z.object({
        flow: FlowRef,
        nodes: z.string().transform(t => t.split(",").map(n => n.trim()).filter(Boolean)).pipe(z.array(z.string()).min(1)).meta(fieldHelp(["The Nodes whose outputs to give, by id, separated by commas, such as `keep, ask`. They come from the newest finished Run in which the first of them finished."], ["keep, ask"])),
      }),
      output: z.object({
        run: z.string().nullable().describe("The Run they come from: the newest finished one in which the first named Node finished, or null when there is none."),
        outputs: z.record(z.string(), z.unknown()).describe("Each named Node's last output in that Run, by id; one that didn't finish, such as a question that timed out, is left out."),
      }),
      run: async ({ flow, nodes }, { key }) => {
        const { log } = sources()
        // The newest finished Run, other than the one asking, in which the first named Node finished: one that failed before it would lose what last time remembered.
        const asking = askedBy(key)
        const filter = { flowId: flow, status: [...FINISHED] }
        let cursor: string | undefined
        for (let scanned = 0; scanned < MAX_LOOKBACK; ) {
          const page = log.runsAfter(filter, { limit: 20, cursor })
          for (const { run } of page) {
            scanned++
            if (run.id === asking) continue
            const events = log.read(run.id)
            if (!events.some(e => e.kind === "node.finished" && e.nodeId === nodes[0])) continue
            const redact = redactorFor(events, secrets())
            const outputs: Record<string, unknown> = {}
            for (const e of events) if (e.kind === "node.finished" && nodes.includes(e.nodeId)) outputs[e.nodeId] = maskDeep(e.output, redact)

            return { run: run.id, outputs }
          }
          if (page.length < 20) break
          cursor = page.at(-1)!.cursor
        }

        return { run: null, outputs: {} }
      },
    }),

    readRun: op({
      effect: "read",
      input: z.object({
        run: RunRef,
        outputChars: z.coerce.number().int().positive().max(20_000).default(2000).meta(fieldHelp(["The most characters to give of the output of each Node that failed or gate that didn't pass, from its end, up to 20000. Defaults to `2000`."])),
      }),
      output: z.object({ run: Run, nodes: z.array(Node).describe("Each Node the Run reached, in the order it reached them.") }),
      run: async ({ run: ref, outputChars }) => {
        const from = sources()
        const run = runOf(from, ref)
        const events = from.log.read(run.id)
        const redact = redactorFor(events, secrets())
        const nodes = nodeLines(events, graphOf(from.versions, run)?.nodes ?? [], redact).map(n => {
          // A gate that didn't pass is finished, not failed, yet its output is often why the Run failed.
          const output = n.state === "failed" || (n.type === "gate" && n.port === "fail") ? nodeOutput(events, n.nodeId, redact) : ""

          return {
            id: n.nodeId, type: n.type, status: n.state, costUsd: n.costUsd, attempts: n.attempts,
            ...(n.durationMs !== undefined && { durationSec: n.durationMs / 1000 }),
            ...(n.port && { port: n.port }),
            // A reason can quote a whole output too.
            ...(n.reason && { reason: n.reason.slice(0, outputChars) }),
            ...(output && tail(output, outputChars)),
          }
        })

        return { run: runShower(from)(run), nodes }
      },
    }),

    // What an agent writes about a Run can quote anything it read, so a Flow passes it through here before posting it.
    redact: op({
      effect: "read",
      input: z.object({
        run: RunRef,
        text: z.string().meta(fieldHelp(["The text to clean, such as a comment about the Run. Names the Run or its Flow records, email addresses and secrets are replaced in it."], ["{{nodes.report.output.summary}}"])),
      }),
      output: z.object({ text: z.string().describe("The text with those replaced.") }),
      run: async ({ run: ref, text }) => {
        const from = sources()
        const run = runOf(from, ref)

        return { text: redactor(namesIn([from.log.read(run.id), graphOf(from.versions, run)]), secrets())(text) }
      },
    }),

    scorecard: op({
      effect: "read",
      input: z.object({
        flow: FlowRef,
        last: z.coerce.number().int().positive().optional().meta(fieldHelp(["Scores only the newest so many finished Runs, such as `50`. Left out, all of them."], [50])),
        merged: Flag.default(false).meta(fieldHelp(["`true` makes one row of versions with the same graph; `false` (the default) keeps a row each."])),
      }),
      output: z.object({
        smallSample: z.number().int().describe("Below this many Runs, a row says little."),
        rows: z.array(z.object({
          flowVersion: z.number().int(),
          flowHash: z.string().optional(),
          runs: z.number().int(),
          statuses: Counts,
          endings: z.array(z.object({ nodeId: z.string(), runs: z.number().int(), statuses: Counts.partial() })).describe("The Nodes its Runs that didn't succeed ended at."),
          costUsd: Spread,
          totalCostUsd: z.number().describe("What all its Runs cost together, in dollars."),
          durationMs: Spread,
          prs: z.object({ runs: z.number(), merged: z.number(), closed: z.number(), open: z.number(), unknown: z.number() }),
          versions: z.array(z.number().int()).optional(),
        })).describe("One row per version, oldest first."),
      }),
      run: async ({ flow, last, merged }) => ({
        smallSample: SMALL_SAMPLE,
        rows: await scorecardOf({ ...sources(), flowId: flow, ...(last !== undefined && { last }), merged }, prState),
      }),
    }),

    // Who saved a version, and the note they gave it, stay behind: both can name someone.
    flowVersions: op({
      effect: "read",
      input: z.object({
        flow: FlowRef,
        from: Version.optional().meta(fieldHelp(["The older version to compare, such as `3`; what changed since is in `changes`. Left out, nothing is compared."], [3])),
        to: Version.optional().meta(fieldHelp(["The newer version to compare, such as `4`. Left out, the newest."], [4])),
        limit: z.coerce.number().int().positive().default(20).meta(fieldHelp(["The most versions to list, newest first. Defaults to `20`."])),
      }).refine(i => i.to === undefined || i.from !== undefined, { path: ["to"], message: "give from too, the version to compare it with" }),
      output: z.object({
        versions: z.array(z.object({
          version: z.number().int(),
          hash: z.string().nullable(),
          savedAt: z.string(),
          source: z.string().nullable().describe("Where it came from: canvas, file, git, restore or run."),
          runs: z.number().int(),
          succeeded: z.number().int(),
          sameAs: z.number().int().nullable().describe("An earlier version with the same graph."),
        })),
        changes: z.object({
          from: z.number().int(),
          to: z.number().int(),
          same: z.boolean().describe("True when the graph is the same: only the layout or the notes differ, if anything."),
          notesSame: z.boolean().describe("True when no note was added, removed or changed; a note moved or resized is layout."),
          text: z.string().describe("What changed, Node by Node, with prompts as line diffs."),
        }).optional(),
      }),
      run: async ({ flow, from, to, limit }) => {
        const { log, versions } = sources()
        const { rows } = historyOf(versions.list(flow), log.runs({ flowId: flow }))
        const listed = rows.slice(0, limit).map(({ version, hash, savedAt, source, runs, succeeded, sameAs }) => ({ version, hash, savedAt, source, runs, succeeded, sameAs }))
        if (from === undefined) return { versions: listed }

        const side = (version: number | undefined) => {
          const found = version === undefined ? undefined : versions.get(flow, version)
          if (!found) throw new Error(`fl0: ${flow} has no version ${version ?? "yet"}`)

          return { label: `v${found.version} (${shortHash(found.flow)})`, flow: found.flow }
        }
        const [a, b] = [side(from), side(to ?? rows[0]?.version)]
        const diff = diffFlows(a.flow, b.flow)
        const redact = redactor(namesIn([a.flow, b.flow]), secrets())

        return { versions: listed, changes: { from: a.flow.version, to: b.flow.version, same: diff.same, notesSame: diff.notesSame, text: redact(formatFlowDiff(flow, a, b, diff, { prompts: true }).join("\n")) } }
      },
    }),

    flowStats: op({
      effect: "read",
      input: z.object({
        flow: z.string().min(1).optional().meta(fieldHelp(["Only this Flow, by id, such as `bug-to-pr`. Left out, every valid Flow in the folder."], ["bug-to-pr"])),
        days: z.enum(["7", "30", "all"]).default("30").meta(fieldHelp(["The period: Runs that started in the last `7` or `30` days, today included, or `all` of them. Defaults to `30`."])),
      }),
      output: z.object({ flows: z.array(Stats).describe("One entry per Flow, those with no Runs included.") }),
      run: async ({ flow, days }) => {
        const { flows, log, versions, switches } = sources()
        const entries = (await flows.list()).filter(e => flow === undefined || e.id === flow)
        if (flow !== undefined && !entries.length) throw new Error(`fl0: no Flow ${flow} in the folder`)
        if (flow !== undefined && !entries[0]!.ok) throw new Error(`fl0: Flow ${flow} isn't valid, so it has no stats; see fl0 validate`)

        const stats = await readFlowStats({ flows: { list: async () => entries }, log, versions, switches }, days === "all" ? days : days === "7" ? 7 : 30, new Date(now()))
        // The name and trigger are the only free text: a trigger's config can say whose tickets it takes.
        const named = stats.map(s => {
          const redact = redactor(namesIn(entries.find(e => e.id === s.id)), secrets())

          return { ...s, name: redact(s.name), trigger: { ...s.trigger, detail: redact(s.trigger.detail) } }
        })

        return { flows: maskDeep(named, text => maskSecrets(text, secrets())) }
      },
    }),

    setFlowEnabled: op({
      effect: "idempotent",
      input: z.object({
        flow: FlowRef,
        enabled: Flag.meta(fieldHelp(["`true` lets the Flow's triggers start Runs; `false` stops them. Runs going or waiting carry on."])),
      }),
      output: z.object({
        flow: z.string(),
        enabled: z.boolean(),
        at: z.string().describe("When it was last switched, as an ISO time."),
      }),
      run: async ({ flow, enabled }, { key }) => {
        const { flows, log, switches } = sources()
        if (!(await flows.list()).some(e => e.id === flow)) throw new Error(`fl0: no Flow ${flow} in the folder`)

        // Already switched so: the record keeps who did it, on a repeated attempt too.
        const was = switches.state(flow)
        if (was.at !== null && was.enabled === enabled) return { flow, enabled, at: was.at }
        const { at } = switches.set(flow, enabled, `${askingFlow({ log }, key)}, Run ${askedBy(key)}`)

        return { flow, enabled, at }
      },
    }),

    retryRun: op({
      effect: "keyed",
      input: z.object({
        run: RunRef,
        from: z.string().min(1).optional().meta(fieldHelp(["The Node to carry on from, by id, such as `build`; it must have started in the Run. Left out, where the Run stopped."], ["build"])),
        budgetUsd: z.coerce.number().positive().optional().meta(fieldHelp(["The Run's whole budget in dollars from now on, what it has spent included, such as `20`. Left out, the budget it had."], [20])),
      }),
      output: z.object({
        runId: z.string(),
        from: z.string().describe("The Node it carries on from."),
        retried: z.boolean().describe("False when an earlier attempt of this Node had already retried it."),
      }),
      run: async ({ run: ref, from, budgetUsd }, { key }) => {
        const { log } = sources()
        const run = runOf({ log } as Fl0Sources, ref)
        const already = () => {
          const mine = log.read(run.id).find(e => e.kind === "run.retried" && e.key === key)

          return mine?.kind === "run.retried" ? { runId: run.id, from: mine.from, retried: false } : undefined
        }
        const before = already()
        if (before) return before

        const driver = retrier()
        if (!driver) throw new Error("fl0: a Run is retried only from fl0 watch or fl0 serve, as this process ends with its own Run")
        const by = askingFlow({ log }, key)
        const outcome = await retryRun(log, driver.waits, driver.load, run.id, { by, key, ...(from !== undefined && { from }), ...(budgetUsd !== undefined && { budgetUsd }) })
        if (outcome.kind === "retrying") return { runId: run.id, from: outcome.from, retried: true }

        // An attempt cut off while its retry was starting may have got there first.
        const since = already()
        if (since) return since
        throw new Error(`fl0: ${outcome.kind === "refused" ? redactorFor(log.read(run.id), secrets())(outcome.reason) : `no Run ${ref}`}`)
      },
    }),
  }
}
