import { AgentExecutor, Engine, FlowWorkspaces, GitWorktrees, SharedFolder, SkillLibrary, StoreExecutor, basicExecutors } from "@fl0/engine"
import { SqliteEventLog, openDb } from "@fl0/db"
import { adapters } from "./adapters.ts"
import { dbPath, libraryDir, workRepo, worktreesDir } from "./paths.ts"

// The engine as `fl0 run` and `fl0 watch` both use it: one event log, every executor, every adapter.
export function makeEngine(library = new SkillLibrary(libraryDir)): { engine: Engine; log: SqliteEventLog } {
  const log = new SqliteEventLog(openDb(dbPath))
  const workspaces = new FlowWorkspaces({
    shared: new SharedFolder(workRepo),
    worktree: new GitWorktrees({ repo: workRepo, root: worktreesDir }),
  })
  const executors = { ...basicExecutors, agent: new AgentExecutor({ library }), store: new StoreExecutor(adapters) }

  return { engine: new Engine({ log, executors, workspaces }), log }
}
