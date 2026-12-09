import { defineAdapter } from "../adapter.ts"

// An MCP client of the itsaplan server. Columns are chosen by stateType, ids resolved per project.
export const itsaplan = defineAdapter({
  id: "itsaplan",
  connect: async () => {},
  triggers: {},
  ops: {},
})
