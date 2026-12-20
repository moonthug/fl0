import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk"
import { AgentExecutor, Engine, JudgeExecutor, FlowWorkspaces, GitWorktrees, HumanExecutor, SharedFolder, SkillLibrary, StoreExecutor, SubflowExecutor, basicExecutors, channelRegistry, nodeQuery } from "@fl0/engine"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { adapters, github } from "./adapters.ts"
import { outputCatalog } from "./catalog.ts"
import { FlowFolder } from "./flows.ts"
import { dbOptions, dbPath, flowsDir, libraryDir, workRepo, worktreesDir } from "./paths.ts"
import { type Telemetry, startTelemetry, tracedEngine, tracedQuery } from "./telemetry/index.ts"
import { flowLoader } from "./waiting.ts"

// The engine as `fl0 run` and `fl0 watch` both use it: one event log, every executor, every adapter.
// With an OTLP endpoint set, every Run it starts is also exported as a trace.
export function makeEngine(library = new SkillLibrary(libraryDir), telemetry = startTelemetry()): { engine: Engine; log: SqliteEventLog; telemetry?: Telemetry } {
  const db = openDb(dbPath, dbOptions)
  const log = new SqliteEventLog(db)
  const versions = new FlowVersions(db)
  const workspaces = new FlowWorkspaces({
    shared: new SharedFolder(workRepo),
    // Each run fetches origin's default branch as the App and starts there, whatever the checkout has out.
    worktree: new GitWorktrees({ repo: workRepo, root: worktreesDir, fetchEnv: github.fetchEnv }),
  })
  // Agents and judges run without this fl0's paths and secrets, with telemetry or not.
  const sdk = nodeQuery(sdkQuery)
  const query = telemetry && { query: tracedQuery(sdk) }
  const agent = new AgentExecutor({ library, ...query })
  // After basicExecutors, so judge decisions reach a model; expr ones are still evaluated in place.
  const decision = new JudgeExecutor({ query: telemetry ? tracedQuery(sdk) : sdk })
  const channels = channelRegistry(adapters)
  const folder = new FlowFolder(flowsDir, () => library.names(workRepo), adapters, outputCatalog(adapters))
  // A subflow node's child Flow is read when the node runs, and recorded as startRun does, so the child Run's graph is in the history; one that isn't valid counts as missing.
  const subflow = new SubflowExecutor({
    flows: async (id, left) => {
      // A child Run left by an earlier process goes on with the version it started on.
      if (left) return flowLoader(versions, folder)(id, left.version, left.runId)
      const entry = await folder.get(id)

      return entry?.ok ? versions.recordOnce(entry.flow, { source: "run" }).flow : undefined
    },
    // The engine is built from its executors, so the executor asks for it only once a node runs.
    engine: () => engine,
    log,
  })
  const options = { log, executors: { ...basicExecutors, agent, decision, store: new StoreExecutor(adapters), human: new HumanExecutor(channels), subflow }, workspaces, channels }
  const engine: Engine = telemetry ? tracedEngine(options, telemetry.tracer) : new Engine(options)

  return { engine, log, ...(telemetry && { telemetry }) }
}
