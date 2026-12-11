import { type Adapter, createGithub, itsaplan, matrix, rocketchat } from "@fl0/adapters"
import { workRepo } from "./paths.ts"

// The repo comes from the work repo's origin, not the cwd's: a pinned release's own origin is the local checkout.
export const github = createGithub({ cwd: workRepo })

// Every adapter fl0 knows, by id: store nodes, adapter triggers and validation all look them up here.
export const adapters: Record<string, Adapter> = { [github.id]: github, [itsaplan.id]: itsaplan, [matrix.id]: matrix, [rocketchat.id]: rocketchat }
