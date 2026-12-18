# AGENTS.md

fl0 runs **Flows**: graphs drawn on a canvas and executed by an engine. Use the words in [GLOSSARY.md](GLOSSARY.md) in code, docs and tickets: a Flow is never a factory, pipeline or workflow.

## Working here

- **Done** means `pnpm typecheck && pnpm test` is green, and `pnpm fl0 validate` passes after any change to `packages/graph` or `flows/`.
- **fl0 is built by fl0** ([ADR 0001](docs/adr/0001-dogfood-fl0.md)). Build what the dogfood flow needs next; a feature is done when that flow uses it.
- **Decisions** that are hard to reverse get an ADR in `docs/adr/`, numbered in sequence.
- **On GitHub, fl0 acts only as its App**, `fl0-app[bot]` ([ADR 0004](docs/adr/0004-fl0-acts-on-github-as-its-app.md)): commits, pushes, PRs and comments, by hand or in a run. Every change reaches `main` through a PR, merged once a person approves it.

## Conventions

- `@fl0/graph` is the contract the canvas, engine and plugin share, and it runs in the browser: keep it free of `node:` imports and I/O.
- Internal packages export TypeScript source (`"exports": "./src/index.ts"`) and import with `.ts` extensions. Only apps build.
- Tailwind only sees complete class names, so map node types to full class strings (see `apps/web/src/nodes/NodeCard.tsx`), never `border-node-${type}`.
- The custom daisyUI theme in `apps/web/src/app.css` defines every size, radius and border variable; components render without padding if one is missing.
- A new dependency with an install script fails `pnpm install` until approved: `pnpm approve-builds <package>`.
- A change to `packages/graph/src/schema.ts` that would make an existing Flow invalid, or change what it does, needs a migration appended to `packages/graph/src/migrations.ts` ([ADR 0014](docs/adr/0014-a-flow-records-its-format-and-migrates-on-load.md)); adding an optional field doesn't. Never edit a migration that has shipped.
- A change to a table in `packages/db/src/schema.ts` needs a database migration; `pnpm test` fails without one.
- Name each migration for what it adds: `pnpm --filter @fl0/db db:generate --name <what_it_adds>`. Without `--name`, drizzle-kit makes up a random one.
- Comments are one line and say why.
