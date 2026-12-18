# A Flow records its format, and is migrated when it is read

fl0 runs in other folders, each with its own Flow files and its own `fl0.db`, which nobody updates by hand when fl0 changes. The database had migrations; a Flow had none, and didn't say which shape it was written in. Old shapes were read by two upgrades inside the schema's parse (`upgradeNode` for a human node's `channel`, `upgradeEdges` for `on`, [ADR 0009](0009-edges-leave-on-ports.md)), which ran on every Flow, old or new, and could not tell one from the other.

## Decision

- **A Flow has a `format`, a whole number, separate from `version`.** `version` counts saves; `format` says which shape the file is in. A Flow without one is format 1. `FLOW_FORMAT` in `@fl0/graph` is the format this fl0 writes.
- **`@fl0/graph` keeps an ordered list of migrations**, `MIGRATIONS` in `packages/graph/src/migrations.ts`. Entry *i* takes a Flow from format *i + 1* to *i + 2*, so `FLOW_FORMAT` is the list's length plus one. Each is a pure function from one plain object to the next: no `node:` imports, no I/O, and nothing imported from today's schema, so a later schema change can't alter what an old migration does. A shipped migration is never edited; the next change appends one.
- **The first migration is the two old upgrades.** Format 1 to 2 turns a human node's `channel` into `channels` and names each edge's port from its `on` and `when`. The schema no longer upgrades anything itself.
- **Reading migrates, before validation.** `Flow.parse` and `validateFlow` run `migrateFlow` first, so files, the API and the versions stored in `flows` and `run_flows` all come out in the current format. The engine migrates the Flow it is given on `start` and `adopt` too, as a stored version that no longer validates still reaches it.
- **Reading never writes.** A file or a stored row stays as it is; a Flow gains `format` in its file on its next save.
- **A newer format is refused.** A Flow whose `format` is above `FLOW_FORMAT` fails validation on `format` with a message that says to update fl0, and the engine won't start or adopt it. A waiting Run on such a Flow is left waiting for a fl0 that can run it.
- **A change that would make an existing Flow invalid, or change what it does, needs a migration.** Adding an optional field doesn't.
- **A table change needs a database migration**, and a test in `@fl0/db` fails when `schema.ts` and the newest migration snapshot differ.

## Considered Options

- **Keep upgrading inside the schema.** Rejected: each upgrade ran on every Flow for ever, could not be ordered against the others, and a Flow from a newer fl0 was misread rather than refused.
- **Rewrite files and rows when fl0 starts.** Rejected: a Flow file is in a git repo someone else owns, and a change there should come from a save a person made. Stored versions are history and stay as saved.
- **Use `version` for the format.** Rejected: it counts saves of one Flow, and runs resume by it.

## Consequences

- A Flow already in the current format is no longer run through the format 1 upgrades, so an edge in it with no `port`, or with a `when` that restates its port, is kept as written. An edge with no port still leaves on its source's default. A kept `when` is not harmless: the engine tests it as well as the port, and `output = true` is never true of a judge decision's output, so such an edge is never taken. So nothing that writes a current-format Flow may add one: the canvas draws a branch edge with its port and label only, and the prompt for a suggested Flow says the same.
- A fl0 older than a Flow's format can't open it. Update fl0 in that folder.
