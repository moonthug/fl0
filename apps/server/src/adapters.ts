import { type Adapter, type OpenPullRequest, type OpenPullRequests, createGithub, createItsaplan, createRocketChat } from "@fl0/adapters"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { SkillLibrary } from "@fl0/engine"
import { AdapterErrors } from "./adapter-errors.ts"
import { outputCatalog } from "./catalog.ts"
import { createFl0 } from "./fl0-adapter/index.ts"
import { FlowSwitch } from "./flow-switch.ts"
import { FlowFolder } from "./flows.ts"
import { dbOptions, dbPath, flowsDir, libraryDir, workRepo } from "./paths.ts"
import { cachedPrState, prStateFrom } from "./scorecard.ts"

// A trigger's poll errors go here, so fl0 watch can keep them for the Logs page.
export const adapterErrors = new AdapterErrors()

// The repo comes from the work repo's origin, not the cwd's: a pinned release's own origin is the local checkout.
export const github = createGithub({ cwd: workRepo, onError: error => adapterErrors.report("github", "trigger", error) })
const itsaplan = createItsaplan({
  onError: (source, error) => adapterErrors.report("itsaplan", source, error),
  openPullRequests: openPullRequestsFrom(github.ops.listPullRequests),
})
const rocketchat = createRocketChat({ onError: (source, error) => adapterErrors.report("rocketchat", source, error) })

// A branch's open PRs through the github adapter, in the repo it is set up for, so the queue can tell whether a ticket stacks on its blocker's.
export function openPullRequestsFrom(op: Adapter["ops"][string] | undefined): OpenPullRequests | undefined {
  if (!op) return undefined
  return async head => {
    // A read has no side effect to key, so any key will do.
    const read = { key: `queue:stack:${head}`, signal: AbortSignal.timeout(60_000) }
    const { pullRequests } = await op.run(op.input.parse({ state: "open", head }) as never, read) as { pullRequests: (OpenPullRequest & { fork?: boolean })[] }

    // A fork's branch only shares the name with the one fl0 pushed, so its PR is not the blocker's.
    return pullRequests.filter(pr => !pr.fork).map(({ number, url, draft, base }) => ({ number, url, draft, base }))
  }
}

// fl0 itself: its database is opened on first use, so validate and tests that only read the catalog never touch it.
export const fl0 = createFl0({
  open: () => {
    const db = openDb(dbPath, dbOptions)
    const library = new SkillLibrary(libraryDir)
    const flows = new FlowFolder(flowsDir, () => library.names(workRepo), adapters, outputCatalog(adapters))

    return { log: new SqliteEventLog(db), versions: new FlowVersions(db), flows, switches: new FlowSwitch(db) }
  },
  prState: cachedPrState(prStateFrom(github.ops.readPullRequest)),
  onError: (trigger, error) => adapterErrors.report("fl0", trigger, error),
})

// Every adapter fl0 knows, by id: store nodes, adapter triggers and validation all look them up here.
export const adapters: Record<string, Adapter> = { [github.id]: github, [itsaplan.id]: itsaplan, [rocketchat.id]: rocketchat, [fl0.id]: fl0 }
