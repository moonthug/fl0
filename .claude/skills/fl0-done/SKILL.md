---
name: fl0-done
description: How to check a change to fl0 is done. Use before reporting work on fl0 as finished.
---

A change to fl0 is done when all of these pass from the repo root:

1. `pnpm typecheck`
2. `pnpm test`
3. `pnpm fl0 validate`, after any change to `packages/graph` or `flows/`

Report each command's result in your output. When one fails, fix it and run all three again.
