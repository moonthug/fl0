import { type Adapter, github, itsaplan } from "@fl0/adapters"

// Every adapter fl0 knows, by id: store nodes, adapter triggers and validation all look them up here.
export const adapters: Record<string, Adapter> = { [github.id]: github, [itsaplan.id]: itsaplan }
