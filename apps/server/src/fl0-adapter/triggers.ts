import { NOT_STARTED, processMemory, type TriggerDef, type TriggerMemory } from "@fl0/adapters"
import type { RunSummary } from "@fl0/db"
import { fieldHelp } from "@fl0/graph"
import { z } from "zod"
import { FINISHED, Run, endSeqOf, failedAtOf, runShower, setGoingBy, type Fl0Sources } from "./runs.ts"

export type TriggerDeps = { sources: () => Fl0Sources; onError: (trigger: string, error: unknown) => void; now: () => number }

const trigger = <C extends z.ZodType, P extends z.ZodType>(def: TriggerDef<C, P>) => def

const Every = z.coerce.number().positive().default(10).meta(fieldHelp(["Seconds between looks for Runs that ended. Defaults to `10`."]))
const OneFlow = z.string().min(1).optional().meta(fieldHelp(["Only Runs of this Flow, by id, such as `bug-to-pr`. Left out, every Flow but this one."], ["bug-to-pr"]))

const validPattern = (text: string) => {
  try {
    return Boolean(new RegExp(text))
  } catch {
    return false
  }
}

// Node config is text, so statuses arrive comma separated.
export const statusList = <T extends string>(statuses: readonly [T, ...T[]]) =>
  z.union([z.string(), z.array(z.string())]).transform(v => (Array.isArray(v) ? v : v.split(",")).map(s => s.trim()).filter(Boolean)).pipe(z.array(z.enum(statuses)))

// What a trigger fires with; one with a key fires only once for it, whichever Run's ending offers it.
type Offer<P> = { payload: P; once?: string }

type Look<P> = {
  // What to remember when first watched, besides where the log ends.
  baseline?: () => string[]
  // What a Run's ending offers, if anything; asked again for one no Run could start on yet.
  offer: (run: RunSummary) => Offer<P> | undefined
}

const CURSOR = "seq:"
const OWED = "owed:"
// SQLite caps the variables in one statement.
const CHUNK = 500

// Looks for Runs that ended since the last look: one indexed query when nothing happened.
// Its memory holds how far it has looked and the endings owed, each from before it is fired until a Run is taken on for it, so a restart loses none.
function watchEndings<P>(name: string, deps: TriggerDeps, intervalSec: number, fire: (payload: P) => Promise<unknown> | undefined, memory: TriggerMemory, look: (sources: Fl0Sources) => Look<P>): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const cursor = () => Math.max(0, ...memory.keys().filter(k => k.startsWith(CURSOR)).map(k => Number(k.slice(CURSOR.length))))
  const moveTo = (seq: number, owed: string[]) => {
    const older = memory.keys().filter(k => k.startsWith(CURSOR) && k !== `${CURSOR}${seq}`)
    memory.add([`${CURSOR}${seq}`, ...owed])
    memory.forget(older)
  }

  const endedSince = ({ log }: Fl0Sources, from: number) => {
    const { runIds, seq } = log.touchedSince(from)
    const ended = Array.from({ length: Math.ceil(runIds.length / CHUNK) }, (_, i) => runIds.slice(i * CHUNK, (i + 1) * CHUNK))
      .flatMap(ids => log.runs({ runIds: ids, status: [...FINISHED] }))
      // A finished Run is touched again as its worktree goes, and one ending after touchedSince is the next look's.
      .flatMap(run => {
        const at = endSeqOf(log, run.id)

        return at !== undefined && at > from && at <= seq ? [`${OWED}${at}:${run.id}`] : []
      })

    return { ended, seq }
  }

  const tick = () => {
    const sources = deps.sources()
    const { baseline, offer } = look(sources)
    if (!memory.primed()) return memory.add([`${CURSOR}${sources.log.lastSeq()}`, ...(baseline?.() ?? [])])

    const from = cursor()
    const { ended, seq } = endedSince(sources, from)
    if (seq !== from) moveTo(seq, ended)

    const owed = memory.keys().filter(k => k.startsWith(OWED)).map(key => {
      const [at, ...id] = key.slice(OWED.length).split(":")

      return { key, at: Number(at), runId: id.join(":") }
    }).sort((a, b) => a.at - b.at)
    for (const { key, at, runId } of owed) {
      if (stopped) return
      const run = sources.log.run(runId)
      // Retried since it was owed: its new ending is offered instead.
      const offered = run?.finishedAt && endSeqOf(sources.log, runId) === at ? offer(run) : undefined
      if (!offered || (offered.once && memory.has(offered.once))) {
        memory.forget([key])
        continue
      }
      const done = fire(offered.payload)
      // No Run started for it, so it stays owed to the next look.
      if (!done) continue
      if (offered.once) memory.add([offered.once])
      memory.forget([key])
      void done.then(end => {
        if (end !== NOT_STARTED) return
        memory.add([key])
        if (offered.once) memory.forget([offered.once])
      }, () => {})
    }
  }

  const loop = () => {
    try {
      tick()
    } catch (err) {
      deps.onError(name, err)
    }
    if (!stopped) timer = setTimeout(loop, intervalSec * 1000)
  }
  // Not at once, so the watcher has the Flow in hand before anything fires.
  timer = setTimeout(loop, 0)

  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

export function fl0Triggers(deps: TriggerDeps) {
  // Both Run triggers: each ending once, never one the listening Flow set going.
  const onRun = <P>(name: string, c: { flow?: string; intervalSec: number }, listener: string | undefined, fire: (payload: P) => Promise<unknown> | undefined, memory: TriggerMemory | undefined, payloadOf: (run: Run) => P | undefined) =>
    watchEndings<P>(name, deps, c.intervalSec, fire, memory ?? processMemory(), ({ log, versions }) => {
      const show = runShower({ log, versions })

      return {
        offer: run => {
          if (c.flow !== undefined && run.flowId !== c.flow) return undefined
          const failedAt = run.status === "succeeded" ? undefined : failedAtOf(run.id, log.read(run.id))
          const payload = payloadOf({ ...show(run), ...(failedAt && { failedAt }) })
          if (payload === undefined || (listener !== undefined && setGoingBy(log, listener, run.id))) return undefined

          return { payload }
        },
      }
    })

  return {
    "run.finished": trigger({
      config: z.object({
        flow: OneFlow,
        status: statusList(FINISHED).optional().meta(fieldHelp(["Only Runs that ended so, separated by commas: `succeeded`, `failed`, `stuck` or `stopped`. Left out, any."], ["failed,stuck"])),
        ending: z.string().min(1).refine(validPattern, "not a valid pattern").optional()
          .meta(fieldHelp(["Only Runs whose ending matches this pattern (a regular expression, upper or lower case), such as `budget spent` or `^build failed`. Left out, any."], ["budget spent"])),
        maxAgeMin: z.coerce.number().positive().optional().meta(fieldHelp(["Only Runs that ended in the last so many minutes, such as `1440` for a day, so a Flow switched on again skips older ones. Left out, any age."], [1440])),
        intervalSec: Every,
      }),
      payload: z.object({ run: Run.describe("The Run that ended.") }),
      watch: (c, fire, memory, listener) => {
        const pattern = c.ending === undefined ? undefined : new RegExp(c.ending, "i")

        const tooOld = (run: Run) => c.maxAgeMin !== undefined && run.finishedAt !== undefined && deps.now() - Date.parse(run.finishedAt) > c.maxAgeMin * 60_000

        return onRun<{ run: Run }>("run.finished", c, listener?.flowId, fire, memory, run =>
          (c.status?.length && !(c.status as string[]).includes(run.status)) || (pattern && !pattern.test(run.ending ?? "")) || tooOld(run) ? undefined : { run })
      },
    }),

    "run.overspent": trigger({
      config: z.object({ flow: OneFlow, intervalSec: Every }),
      payload: z.object({ run: Run.describe("The Run that ended past its budget; overspentUsd says by how much.") }),
      watch: (c, fire, memory, listener) => onRun<{ run: Run }>("run.overspent", c, listener?.flowId, fire, memory, run => (run.overspentUsd ? { run } : undefined)),
    }),

    "version.settled": trigger({
      config: z.object({
        flow: z.string().min(1).optional().meta(fieldHelp(["Only versions of this Flow, by id, such as `bug-to-pr`. Left out, every Flow but this one."], ["bug-to-pr"])),
        runs: z.coerce.number().int().positive().default(10).meta(fieldHelp(["How many finished Runs a version needs to count as settled. Defaults to `10`."])),
        intervalSec: Every,
      }),
      payload: z.object({
        flow: z.string().describe("The Flow's id."),
        version: z.number().int().describe("The version that settled."),
        runs: z.number().int().describe("How many of its Runs have finished."),
        statuses: z.object({ succeeded: z.number(), failed: z.number(), stuck: z.number(), stopped: z.number() }).describe("How many ended each way."),
        avgCostUsd: z.number().describe("What a Run of it cost on average, in dollars."),
      }),
      watch: (c, fire, memory, listener) => watchEndings("version.settled", deps, c.intervalSec, fire, memory ?? processMemory(), ({ log }) => {
        const keyOf = (run: RunSummary) => `settled:${run.flowId}@${run.flowVersion}`

        return {
          // A version that had settled before it was watched is old news.
          baseline: () => {
            const counts = new Map<string, number>()
            for (const run of log.runs({ ...(c.flow !== undefined && { flowId: c.flow }), status: [...FINISHED] })) counts.set(keyOf(run), (counts.get(keyOf(run)) ?? 0) + 1)

            return [...counts].filter(([, n]) => n >= c.runs).map(([key]) => key)
          },
          offer: run => {
            if (c.flow !== undefined && run.flowId !== c.flow) return undefined
            const runs = log.runs({ flowId: run.flowId, flowVersion: run.flowVersion, status: [...FINISHED] })
            if (runs.length < c.runs || (listener && setGoingBy(log, listener.flowId, run.id))) return undefined
            const ended = (status: string) => runs.filter(r => r.status === status).length

            return {
              once: keyOf(run),
              payload: {
                flow: run.flowId, version: run.flowVersion, runs: runs.length,
                statuses: { succeeded: ended("succeeded"), failed: ended("failed"), stuck: ended("stuck"), stopped: ended("stopped") },
                avgCostUsd: runs.reduce((sum, r) => sum + (r.costUsd ?? 0), 0) / runs.length,
              },
            }
          },
        }
      }),
    }),
  }
}
