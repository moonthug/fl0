import { siRocketdotchat } from "simple-icons"
import { defineAdapter } from "../adapter.ts"
import { RocketChatAppClient, RocketChatClient, resolveRocketChatAppConfig, resolveRocketChatConfig } from "./client.ts"
import { type Env, resolveSettings } from "../settings.ts"
import { rocketChatChannels } from "./channels.ts"
import { checkRocketChat } from "./check.ts"
import { rocketChatOps } from "./ops.ts"
import { streamHub } from "./stream.ts"
import { rocketchatSettings, type RocketChatSettings } from "./settings.ts"
import { rocketChatTriggers } from "./triggers.ts"

export { RocketChatAppClient, RocketChatClient, RocketChatError, resolveRocketChatAppConfig, resolveRocketChatConfig, type RocketChatAppConfig, type RocketChatConfig } from "./client.ts"
export { rocketchatSettings, type RocketChatSettings } from "./settings.ts"
export { checkRocketChat } from "./check.ts"

export interface RocketChatOptions {
  // `adapters.rocketchat` from fl0.yaml; each FL0_ROCKETCHAT_* variable that is set wins over it.
  settings?: RocketChatSettings
  // Where FL0_ROCKETCHAT_* is read from, process.env unless a test or the config loader passes its own.
  env?: Env
  // Reaches the server's REST API; tests fake the server here to see the settings it was given.
  fetch?: typeof fetch
  // Inject a client in tests; otherwise one is made from the settings: url, userId and token.
  client?: () => Promise<RocketChatClient>
  // Inject the fl0 App's client in tests; otherwise one is made from app.url and app.secret, or none when both are unset.
  app?: () => Promise<RocketChatAppClient | undefined>
  onError?: (source: string, error: unknown) => void
}

// Posts to and listens in Rocket.Chat rooms through the REST and realtime APIs.
export function createRocketChat(options: RocketChatOptions = {}) {
  let client: Promise<RocketChatClient> | undefined
  // Read on connect, never at import, so validate and tests run without the settings.
  const vars = () => resolveSettings(rocketchatSettings, options.settings, options.env ?? process.env).env
  const connect = () => {
    client ??= (options.client ?? (async () => new RocketChatClient(resolveRocketChatConfig(vars()), options.fetch)))().then(async c => {
      await c.me()
      return c
    })
    // A failed connect is retried on next use instead of poisoning the adapter.
    client.catch(() => (client = undefined))
    return client
  }
  const app =
    options.app ??
    (async () => {
      const config = resolveRocketChatAppConfig(vars())
      return config && new RocketChatAppClient(config, options.fetch)
    })
  const onError = options.onError ?? ((source, error) => console.error(`rocketchat ${source}: ${(error as Error).message ?? error}`))
  // Triggers and channels share one realtime connection, however many runs are waiting.
  const hub = streamHub(connect)
  return defineAdapter({
    id: "rocketchat",
    settings: rocketchatSettings,
    check: () => checkRocketChat(options),
    icon: { viewBox: "0 0 24 24", body: `<path d="${siRocketdotchat.path}"/>` },
    connect: async () => void (await connect()),
    ops: rocketChatOps(connect),
    triggers: rocketChatTriggers(connect, { onError, hub }),
    channels: rocketChatChannels(connect, app, hub, error => onError("channel", error)),
  })
}

export const rocketchat = createRocketChat()
