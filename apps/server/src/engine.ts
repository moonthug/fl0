import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk"
import { AgentExecutor, Engine, JudgeExecutor, FlowWorkspaces, GitWorktrees, HumanExecutor, commitAs, SharedFolder, SkillLibrary, StoreExecutor, SubflowExecutor, basicExecutors, channelRegistry, nodeQuery } from "@fl0/engine"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { maskSecrets } from "@fl0/graph"
import { adapters, github } from "./adapters.ts"
import { config } from "./config/load.ts"
import { outputCatalog } from "./catalog.ts"
import { FlowFolder } from "./flows.ts"
import { dbOptions, dbPath, flowsDir, libraryDir, workRepo, worktreesDir } from "./paths.ts"
import { type Telemetry, startTelemetry, tracedEngine, tracedQuery } from "./telemetry/index.ts"
import { slotsOf } from "./slots.ts"
import { childFlows, type HumanWaits } from "./waiting.ts"

// One per process, so every Engine the watcher or server makes shares the folder's slots.
const agentSlots = slotsOf(config.agents)

// The engine as `fl0 run` and `fl0 watch` both use it: one event log, every executor, every adapter.
// With an OTLP endpoint set, every Run it starts is also exported as a trace.
// driveChildren hands the child Runs of subflow Nodes to the process's HumanWaits, so the process driving a parent drives and stops its children too.
export function makeEngine(library = new SkillLibrary(libraryDir), telemetry = startTelemetry()): { engine: Engine; log: SqliteEventLog; telemetry?: Telemetry; driveChildren: (waits: HumanWaits) => void } {
  const db = openDb(dbPath, dbOptions)
  const log = new SqliteEventLog(db)
  const versions = new FlowVersions(db)
  // Every Node asks the App who commits as it starts, in a worktree or a shared folder, on a new Run or one resumed.
  commitAs(github.identity)
  const workspaces = new FlowWorkspaces({
    shared: new SharedFolder(workRepo),
    // Each run fetches origin's default branch as the App and starts there, whatever the checkout has out; its commits are the App's too.
    worktree: new GitWorktrees({ repo: workRepo, root: worktreesDir, fetchEnv: github.fetchEnv, identity: github.identity }),
  })
  // Agents and judges run without this fl0's paths and secrets, with telemetry or not.
  const sdk = nodeQuery(sdkQuery)
  const query = telemetry && { query: tracedQuery(sdk) }
  const agent = new AgentExecutor({ library, ...query })
  // After basicExecutors, so judge decisions reach a model; expr ones are still evaluated in place.
  const decision = new JudgeExecutor({ query: telemetry ? tracedQuery(sdk) : sdk })
  const channels = channelRegistry(adapters)
  const folder = new FlowFolder(flowsDir, () => library.names(workRepo), adapters, outputCatalog(adapters))
  // A child Flow comes from the folder and is recorded as startRun does; one that isn't valid counts as missing.
  // Set once the process has built its HumanWaits, which needs the engine first.
  let children: HumanWaits | undefined
  const subflow = new SubflowExecutor({
    ...childFlows(versions, folder),
    // The engine is built from its executors, so the executor asks for it only once a node runs.
    engine: () => engine,
    log,
    drive: runId => children?.drive(runId),
  })
  // What a Node attempt records of its input is masked with fl0's configured secrets too, read once as the canvas's masker does.
  const secrets = config.secretValues()
  const options = { mask: (text: string) => maskSecrets(text, secrets), log, executors: { ...basicExecutors, agent, decision, store: new StoreExecutor(adapters), human: new HumanExecutor(channels), subflow }, workspaces, channels, slots: agentSlots }
  const engine: Engine = telemetry ? tracedEngine(options, telemetry.tracer) : new Engine(options)

  return { engine, log, ...(telemetry && { telemetry }), driveChildren: waits => void (children = waits) }
}
