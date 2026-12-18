import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk"
import { AgentExecutor, Engine, JudgeExecutor, FlowWorkspaces, GitWorktrees, HumanExecutor, SharedFolder, SkillLibrary, StoreExecutor, basicExecutors, channelRegistry } from "@fl0/engine"
import { SqliteEventLog, openDb } from "@fl0/db"
import { adapters, github } from "./adapters.ts"
import { dbPath, libraryDir, workRepo, worktreesDir } from "./paths.ts"
import { type Telemetry, startTelemetry, tracedEngine, tracedQuery } from "./telemetry/index.ts"

// The engine as `fl0 run` and `fl0 watch` both use it: one event log, every executor, every adapter.
// With an OTLP endpoint set, every Run it starts is also exported as a trace.
export function makeEngine(library = new SkillLibrary(libraryDir), telemetry = startTelemetry()): { engine: Engine; log: SqliteEventLog; telemetry?: Telemetry } {
  const log = new SqliteEventLog(openDb(dbPath))
  const workspaces = new FlowWorkspaces({
    shared: new SharedFolder(workRepo),
    // Each run fetches origin's default branch as the App and starts there, whatever the checkout has out.
    worktree: new GitWorktrees({ repo: workRepo, root: worktreesDir, fetchEnv: github.fetchEnv }),
  })
  const query = telemetry && { query: tracedQuery(sdkQuery) }
  const agent = new AgentExecutor({ library, ...query })
  // After basicExecutors, so judge decisions reach a model; expr ones are still evaluated in place.
  const decision = new JudgeExecutor({ ...query })
  const channels = channelRegistry(adapters)
  const options = { log, executors: { ...basicExecutors, agent, decision, store: new StoreExecutor(adapters), human: new HumanExecutor(channels) }, workspaces, channels }

  if (!telemetry) return { engine: new Engine(options), log }

  return { engine: tracedEngine(options, telemetry.tracer), log, telemetry }
}
