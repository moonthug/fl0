import { z } from "zod"
import type { FlowStats } from "../flow-stats.ts"

const Count = z.number().int()

// What GET /api/flows/stats gives for one Flow, described for the canvas; a field left out here would be dropped from the op's output.
export const Stats = z.object({
  id: z.string().describe("The Flow's id."),
  name: z.string(),
  version: Count.describe("The version its file is at."),
  enabled: z.boolean().describe("Whether its triggers may start Runs."),
  trigger: z.object({ kind: z.string(), detail: z.string() }).describe("What starts it: manual, cron or adapter, and how."),
  runs: Count.describe("Runs that started in the period; every figure here is of those."),
  byStatus: z.object({ succeeded: Count, failed: Count, stuck: Count, stopped: Count, running: Count, waiting: Count }),
  timeSec: z.object({ median: z.number().nullable(), p90: z.number().nullable() }).describe("How long finished Runs took, less what they spent waiting on a person."),
  costUsd: z.object({
    total: z.number(),
    avg: z.number(),
    perSuccess: z.number().nullable().describe("The total over the Runs that succeeded; null when none did."),
    wasted: z.number().describe("Spent on Runs that haven't succeeded."),
  }),
  tokens: z.object({ input: Count, output: Count, cacheRead: Count, cacheWrite: Count }).optional().describe("Left out when no Run recorded any."),
  perDay: z.array(Count).describe("Runs per UTC day, oldest first."),
  lastRunAt: z.string().nullable().describe("When its last Run started, before the period included."),
  nextRunAt: z.string().optional().describe("When its schedule ticks next."),
  versions: z.array(z.object({
    version: Count,
    runs: Count,
    successRate: z.number().nullable().describe("Of its finished Runs, from 0 to 1."),
    medianSec: z.number().nullable(),
    avgCostUsd: z.number(),
  })).describe("The versions that ran, newest first."),
  nodes: z.array(z.object({ id: z.string(), type: z.string(), costUsd: z.number(), timeSec: z.number(), failures: Count })).describe("Its Nodes, costliest first."),
  endings: z.array(z.object({ reason: z.string(), runs: Count })).describe("Why Runs ended, such as `budget spent` or `stopped by a person`, commonest first."),
  reworkRuns: Count.describe("Runs that went round a loop again."),
}) satisfies z.ZodType<FlowStats>
