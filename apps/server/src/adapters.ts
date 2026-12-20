import { type Adapter, createGithub, createItsaplan, createRocketChat } from "@fl0/adapters"
import { AdapterErrors } from "./adapter-errors.ts"
import { workRepo } from "./paths.ts"

// A trigger's poll errors go here, so fl0 watch can keep them for the Logs page.
export const adapterErrors = new AdapterErrors()

// The repo comes from the work repo's origin, not the cwd's: a pinned release's own origin is the local checkout.
export const github = createGithub({ cwd: workRepo, onError: error => adapterErrors.report("github", "trigger", error) })
const itsaplan = createItsaplan({ onError: (source, error) => adapterErrors.report("itsaplan", source, error) })
const rocketchat = createRocketChat({ onError: (source, error) => adapterErrors.report("rocketchat", source, error) })

// Every adapter fl0 knows, by id: store nodes, adapter triggers and validation all look them up here.
export const adapters: Record<string, Adapter> = { [github.id]: github, [itsaplan.id]: itsaplan, [rocketchat.id]: rocketchat }
