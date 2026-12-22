import { type Adapter, createGithub, createItsaplan, createRocketChat } from "@fl0/adapters"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { AdapterErrors } from "./adapter-errors.ts"
import { createFl0 } from "./fl0-adapter/index.ts"
import { dbOptions, dbPath, workRepo } from "./paths.ts"
import { cachedPrState, prStateFrom } from "./scorecard.ts"

// A trigger's poll errors go here, so fl0 watch can keep them for the Logs page.
export const adapterErrors = new AdapterErrors()

// The repo comes from the work repo's origin, not the cwd's: a pinned release's own origin is the local checkout.
export const github = createGithub({ cwd: workRepo, onError: error => adapterErrors.report("github", "trigger", error) })
const itsaplan = createItsaplan({ onError: (source, error) => adapterErrors.report("itsaplan", source, error) })
const rocketchat = createRocketChat({ onError: (source, error) => adapterErrors.report("rocketchat", source, error) })

// fl0 itself: its database is opened on first use, so validate and tests that only read the catalog never touch it.
export const fl0 = createFl0({
  open: () => {
    const db = openDb(dbPath, dbOptions)

    return { log: new SqliteEventLog(db), versions: new FlowVersions(db) }
  },
  prState: cachedPrState(prStateFrom(github.ops.readPullRequest)),
  onError: (trigger, error) => adapterErrors.report("fl0", trigger, error),
})

// Every adapter fl0 knows, by id: store nodes, adapter triggers and validation all look them up here.
export const adapters: Record<string, Adapter> = { [github.id]: github, [itsaplan.id]: itsaplan, [rocketchat.id]: rocketchat, [fl0.id]: fl0 }
