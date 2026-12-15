import { siRocketdotchat } from "simple-icons"
import { defineAdapter } from "../adapter.ts"
import { RocketChatAppClient, RocketChatClient, resolveRocketChatAppConfig, resolveRocketChatConfig } from "./client.ts"
import { rocketChatChannels } from "./channels.ts"
import { rocketChatOps } from "./ops.ts"
import { streamHub } from "./stream.ts"
import { rocketChatTriggers } from "./triggers.ts"

export { RocketChatAppClient, RocketChatClient, RocketChatError, resolveRocketChatAppConfig, resolveRocketChatConfig, type RocketChatAppConfig, type RocketChatConfig } from "./client.ts"

export interface RocketChatOptions {
  // Inject a client in tests; otherwise one is made from FL0_ROCKETCHAT_URL, FL0_ROCKETCHAT_USER_ID and FL0_ROCKETCHAT_TOKEN.
  client?: () => Promise<RocketChatClient>
  // Inject the fl0 App's client in tests; otherwise one is made from FL0_ROCKETCHAT_APP_URL and FL0_ROCKETCHAT_APP_SECRET, or none when both are unset.
  app?: () => Promise<RocketChatAppClient | undefined>
  onError?: (source: string, error: unknown) => void
}

// Posts to and listens in Rocket.Chat rooms through the REST and realtime APIs.
export function createRocketChat(options: RocketChatOptions = {}) {
  let client: Promise<RocketChatClient> | undefined
  const connect = () => {
    client ??= (options.client ?? (async () => new RocketChatClient(resolveRocketChatConfig())))().then(async c => {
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
      const config = resolveRocketChatAppConfig()
      return config && new RocketChatAppClient(config)
    })
  const onError = options.onError ?? ((source, error) => console.error(`rocketchat ${source}: ${(error as Error).message ?? error}`))
  // Triggers and channels share one realtime connection, however many runs are waiting.
  const hub = streamHub(connect)
  return defineAdapter({
    id: "rocketchat",
    icon: { viewBox: "0 0 24 24", body: `<path d="${siRocketdotchat.path}"/>` },
    connect: async () => void (await connect()),
    ops: rocketChatOps(connect),
    triggers: rocketChatTriggers(connect, { onError, hub }),
    channels: rocketChatChannels(connect, app, hub, error => onError("channel", error)),
  })
}

export const rocketchat = createRocketChat()
