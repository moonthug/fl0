import { z } from "zod"
import { defineSettings, httpUrl, setting } from "../settings.ts"

// What the Rocket.Chat adapter reads, under `adapters.rocketchat` in fl0.yaml; the token and App secret live in .fl0/.env.
export interface RocketChatSettings {
  url?: string
  userId?: string
  token?: string
  room?: string
  app?: { url?: string; secret?: string }
}

export const rocketchatSettings = defineSettings({
  id: "rocketchat",
  name: "Rocket.Chat",
  settings: [
    setting({
      key: "url",
      label: "Address",
      hint: "Such as https://chat.example.com",
      env: "FL0_ROCKETCHAT_URL",
      required: true,
      description: "The Rocket.Chat server's address.",
      example: "https://chat.example.com",
      schema: httpUrl,
    }),
    setting({
      key: "userId",
      label: "Bot user id",
      hint: "Shown once, with the access token",
      env: "FL0_ROCKETCHAT_USER_ID",
      required: true,
      description: "The bot user's id, shown with its personal access token when the token is made.",
      example: "aBcD1234eFgH5678",
    }),
    setting({
      key: "token",
      label: "Access token",
      hint: "The bot's Account → Personal Access Tokens",
      env: "FL0_ROCKETCHAT_TOKEN",
      required: true,
      secret: true,
      description: "A personal access token of the bot user (its account → Personal Access Tokens).",
      example: "your-rocketchat-token",
    }),
    setting({
      key: "room",
      label: "Room",
      hint: "#name or id; add the bot to it first",
      description: "The room fl0 talks in, as `#name` or its id; the check makes sure the bot can see it. Each node still names its own.",
      example: "#builds",
      schema: z.string().regex(/^(#[^\s#]+|[A-Za-z0-9]+)$/, "is not a room #name or a room id"),
    }),
    setting({
      key: "app.url",
      label: "App address",
      hint: "From the fl0 App's details page; gives questions buttons",
      env: "FL0_ROCKETCHAT_APP_URL",
      description: "Optional: the fl0 Rocket.Chat App's endpoint base, …/api/apps/private/<appId>/<hash>, from its details page. With it questions get buttons.",
      example: "https://chat.example.com/api/apps/private/app-id/hash",
      schema: httpUrl,
      with: ["app.secret"],
    }),
    setting({
      key: "app.secret",
      label: "App secret",
      hint: "As set in the fl0 App's settings",
      env: "FL0_ROCKETCHAT_APP_SECRET",
      secret: true,
      description: "The shared secret set in the fl0 Rocket.Chat App's settings.",
      example: "your-app-secret",
      with: ["app.url"],
    }),
  ],
  guide: {
    summary: "fl0 posts and listens in Rocket.Chat rooms as a bot user, through the REST and realtime APIs.",
    steps: [
      { do: "As an admin, create a bot user, such as build-bot (Administration → Users → New, role bot)." },
      { do: "Signed in as the bot, make a personal access token (avatar → Account → Personal Access Tokens). Rocket.Chat shows the token and the user id once.", gives: ["userId", "token"] },
      { do: "Add the bot to each room fl0 should talk in.", gives: ["room"] },
      { do: "Optional: install the fl0 Rocket.Chat App for questions with buttons, set its shared secret, and copy its endpoint base from the App's details page.", gives: ["app.url", "app.secret"] },
    ],
  },
})
