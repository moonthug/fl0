import { defineAdapter } from "../adapter.ts"

// Talks to GitHub through the gh CLI. Triggers and ops arrive with the first dogfood flow (ADR 0001).
export const github = defineAdapter({
  id: "github",
  connect: async () => {},
  triggers: {},
  ops: {},
})
