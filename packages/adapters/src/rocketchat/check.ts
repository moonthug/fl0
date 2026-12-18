import { answer, CheckProblem, type CheckResult, resolveSettings, secretValues, settingsProblem, shownUrl, step } from "../settings.ts"
import { RocketChatClient, RocketChatError, resolveRocketChatAppConfig, resolveRocketChatConfig } from "./client.ts"
import type { RocketChatOptions } from "./index.ts"
import { rocketchatSettings } from "./settings.ts"

const FIX_REFUSED = "Rocket.Chat refused the bot's login: check userId and FL0_ROCKETCHAT_TOKEN (in .fl0/.env) are the pair shown when the bot's personal access token was made, or make a new one."
const FIX_UNREACHABLE = "Check url is the Rocket.Chat server's address and that this machine can reach it."

// Logs in to Rocket.Chat with the settings and says which user fl0 acts as, on which server and in which room.
export function checkRocketChat(options: RocketChatOptions = {}): Promise<CheckResult> {
  const resolved = resolveSettings(rocketchatSettings, options.settings, options.env ?? process.env)

  return answer(() => secretValues(rocketchatSettings, resolved), async () => {
    const problem = settingsProblem(rocketchatSettings, resolved)
    if (problem) throw problem

    const config = await step(FIX_UNREACHABLE, () => resolveRocketChatConfig(resolved.env))
    const client = new RocketChatClient(config, options.fetch)
    const me = await client.me().catch(error => {
      const refused = error instanceof RocketChatError && (error.status === 401 || error.status === 403)
      throw new CheckProblem(error.message, refused ? FIX_REFUSED : FIX_UNREACHABLE)
    })

    const room = resolved.values.room
    if (room) await step(`Check room is right, and add ${me.username} to it.`, () => client.roomInfo(room))
    const app = (await step("Set app.url to the fl0 App's endpoint base, without a username or password.", () => resolveRocketChatAppConfig(resolved.env))) ? ", asking through the fl0 App (its endpoint isn't checked: it has no call that changes nothing)" : ""

    return `Acts on Rocket.Chat as ${me.username}, on ${shownUrl(config.url)}${room ? `, in ${room}` : ""}${app}.`
  })
}
