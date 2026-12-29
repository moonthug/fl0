import { z } from "zod"
import { defineSettings, httpUrl, setting } from "../settings.ts"

// What the itsaplan adapter reads, under `adapters.itsaplan` in fl0.yaml; the token lives in .fl0/.env.
export interface ItsaplanSettings {
  url?: string
  token?: string
  server?: string
  ticketUrl?: string
}

export const itsaplanSettings = defineSettings({
  id: "itsaplan",
  name: "itsaplan",
  settings: [
    setting({
      key: "url",
      label: "Address",
      hint: "Its MCP endpoint, such as https://plan.example.com/mcp",
      env: "FL0_ITSAPLAN_URL",
      description: "The itsaplan server's MCP endpoint. Left out, the url of Claude Code's MCP server named by `server`.",
      example: "https://plan.example.com/mcp",
      schema: httpUrl,
    }),
    setting({
      key: "token",
      label: "API key",
      hint: "Make one in itsaplan's settings, as the user fl0 acts as",
      env: "FL0_ITSAPLAN_TOKEN",
      secret: true,
      description: "An itsaplan API key for the user fl0 acts as, sent as a Bearer token with url.",
      example: "your-itsaplan-api-key",
    }),
    setting({
      key: "server",
      label: "Claude Code server",
      hint: "The MCP server to use when there is no address",
      env: "FL0_ITSAPLAN_SERVER",
      description: "Without url, the name of the MCP server in Claude Code's config whose url and headers fl0 uses.",
      example: "plan",
      default: "plan",
    }),
    setting({
      key: "ticketUrl",
      label: "Ticket link",
      hint: "Such as https://plan.example.com/browse/{key}",
      env: "FL0_ITSAPLAN_TICKET_URL",
      description: "The address of a ticket's page on the board, with `{key}` where its key goes, so the Flows page can link to it. Left out, a ticket links to its Logs in fl0.",
      example: "https://plan.example.com/browse/{key}",
      schema: z.string().includes("{key}", { message: "ticketUrl needs {key} where the ticket's key goes" }),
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
