import { z } from "zod"
import { defineSettings, setting } from "../settings.ts"

// What the itsaplan adapter reads, under `adapters.itsaplan` in fl0.yaml; the token lives in .fl0/.env.
export interface ItsaplanSettings {
  url?: string
  token?: string
  server?: string
}

export const itsaplanSettings = defineSettings({
  id: "itsaplan",
  settings: [
    setting({
      key: "url",
      env: "FL0_ITSAPLAN_URL",
      description: "The itsaplan server's MCP endpoint. Left out, the url of Claude Code's MCP server named by `server`.",
      example: "https://plan.example.com/mcp",
      schema: z.url({ protocol: /^https?$/, error: "is not an http(s) URL" }),
    }),
    setting({
      key: "token",
      env: "FL0_ITSAPLAN_TOKEN",
      secret: true,
      description: "An itsaplan API key for the user fl0 acts as, sent as a Bearer token with url.",
      example: "your-itsaplan-api-key",
    }),
    setting({
      key: "server",
      env: "FL0_ITSAPLAN_SERVER",
      description: "Without url, the name of the MCP server in Claude Code's config whose url and headers fl0 uses.",
      example: "plan",
      default: "plan",
    }),
  ],
  guide: {
    summary: "fl0 reads and moves tickets in itsaplan through its MCP server, as one itsaplan user.",
    steps: [
      { do: "Pick the itsaplan user fl0 acts as, such as a build-bot user, and add it to the projects fl0 works." },
      { do: "Signed in as that user, create an API key in itsaplan's settings.", gives: ["token"] },
      { do: "Note the server's MCP endpoint, the address Claude Code connects to, such as https://plan.example.com/mcp.", gives: ["url"] },
      { do: "Or leave url and token out, and fl0 uses the MCP server Claude Code already has under the name in server.", gives: ["server"] },
    ],
  },
})
