import type { IAppAccessors, IConfigurationExtend, IHttp, ILogger, IModify, IPersistence, IRead } from "@rocket.chat/apps-engine/definition/accessors"
import { ApiEndpoint, ApiSecurity, ApiVisibility, type IApiEndpointInfo, type IApiRequest, type IApiResponse } from "@rocket.chat/apps-engine/definition/api"
import { App } from "@rocket.chat/apps-engine/definition/App"
import type { IMessage } from "@rocket.chat/apps-engine/definition/messages"
import type { IAppInfo } from "@rocket.chat/apps-engine/definition/metadata"
import { RocketChatAssociationModel, RocketChatAssociationRecord } from "@rocket.chat/apps-engine/definition/metadata"
import { SettingType } from "@rocket.chat/apps-engine/definition/settings"
import type { IUIKitInteractionHandler, IUIKitResponse, UIKitBlockInteractionContext, UIKitViewSubmitInteractionContext } from "@rocket.chat/apps-engine/definition/uikit"
import type { IUIKitModalViewParam } from "@rocket.chat/apps-engine/definition/uikit/UIKitInteractionResponder"
import type { IUser } from "@rocket.chat/apps-engine/definition/users"
import { checkSecret } from "./src/auth"
import { answer, ask, CHOOSE, close, FORM, FORM_VIEW, formValue, formView } from "./src/handlers"
import type { Block, Ports, Question, Reply } from "./src/ports"

const SECRET = "fl0_secret"
const BOT = "bot_username"

// Wires the plain handlers in src/ to the Apps-Engine's accessors.
function ports(read: IRead, modify: IModify, persis: IPersistence | undefined, bot: IUser): Ports {
  const key = (msgId: string) => new RocketChatAssociationRecord(RocketChatAssociationModel.MISC, `fl0-question:${msgId}`)
  return {
    store: {
      get: async msgId => (await read.getPersistenceReader().readByAssociation(key(msgId)))[0] as Question | undefined,
      set: async (msgId, question) => {
        if (!persis) throw new Error("no persistence in this context")
        await persis.updateByAssociation(key(msgId), question, true)
      },
    },
    room: async ref => (ref.startsWith("#") ? await read.getRoomReader().getByName(ref.slice(1)) : await read.getRoomReader().getById(ref))?.id,
    post: async ({ roomId, text, blocks, threadId }) => {
      const room = await read.getRoomReader().getById(roomId)
      if (!room) throw new Error(`no room ${roomId}`)
      const builder = modify.getCreator().startMessage().setRoom(room).setSender(bot).setText(text).setBlocks(blocks as unknown as NonNullable<IMessage["blocks"]>)
      if (threadId) builder.setThreadId(threadId)
      return modify.getCreator().finish(builder)
    },
    update: async (msgId, { text, blocks }) => {
      const builder = await modify.getUpdater().message(msgId, bot)
      builder.setEditor(bot).setText(text).setBlocks(blocks as unknown as NonNullable<IMessage["blocks"]>)
      await modify.getUpdater().finish(builder)
    },
  }
}

async function botUser(read: IRead): Promise<IUser | undefined> {
  const name = await read.getEnvironmentReader().getSettings().getValueById(BOT)
  return typeof name === "string" && name.trim() ? read.getUserReader().getByUsername(name.trim().replace(/^@/, "")) : undefined
}

// An endpoint fl0 calls with its shared secret; the handler gets ports that post as the bot user.
class Endpoint extends ApiEndpoint {
  constructor(app: App, public path: string, private readonly handle: (ports: Ports, body: unknown) => Promise<Reply>) {
    super(app)
  }

  async post(request: IApiRequest, _endpoint: IApiEndpointInfo, read: IRead, modify: IModify, _http: IHttp, persis: IPersistence): Promise<IApiResponse> {
    const refused = checkSecret(request.headers, await read.getEnvironmentReader().getSettings().getValueById(SECRET))
    if (refused) return refused as IApiResponse
    const bot = await botUser(read)
    if (!bot) return { status: 500, content: { error: `set the App's ${BOT} setting to fl0's bot user` } } as IApiResponse
    return (await this.handle(ports(read, modify, persis, bot), request.content)) as IApiResponse
  }
}

export class Fl0App extends App implements IUIKitInteractionHandler {
  constructor(info: IAppInfo, logger: ILogger, accessors: IAppAccessors) {
    super(info, logger, accessors)
  }

  protected async extendConfiguration(configuration: IConfigurationExtend): Promise<void> {
    await configuration.settings.provideSetting({
      id: SECRET,
      type: SettingType.PASSWORD,
      packageValue: "",
      required: true,
      public: false,
      i18nLabel: "fl0 shared secret",
      i18nDescription: "fl0 sends it as X-Fl0-Secret; the same value as FL0_ROCKETCHAT_APP_SECRET.",
    })
    await configuration.settings.provideSetting({
      id: BOT,
      type: SettingType.STRING,
      packageValue: "",
      required: true,
      public: false,
      i18nLabel: "Bot username",
      i18nDescription: "The user fl0 signs in as; questions and answers are posted as this user.",
    })
    await configuration.api.provideApi({
      visibility: ApiVisibility.PRIVATE,
      security: ApiSecurity.UNSECURE,
      endpoints: [new Endpoint(this, "ask", ask), new Endpoint(this, "close", close)],
    })
  }

  async executeBlockActionHandler(context: UIKitBlockInteractionContext, read: IRead, _http: IHttp, persis: IPersistence, modify: IModify): Promise<IUIKitResponse> {
    const data = context.getInteractionData()
    const responder = context.getInteractionResponder()
    const msgId = data.message?.id ?? data.container.id
    const bot = await botUser(read)
    if (!bot || !msgId) return responder.errorResponse()
    const p = ports(read, modify, persis, bot)
    if (data.actionId === CHOOSE && data.value) await answer(p, msgId, data.value, data.user)
    if (data.actionId === FORM) {
      const view = await formView(p, msgId)
      if (view) await modify.getUiController().openModalView(view as unknown as IUIKitModalViewParam, { triggerId: data.triggerId }, data.user)
    }
    return responder.successResponse()
  }

  async executeViewSubmitHandler(context: UIKitViewSubmitInteractionContext, read: IRead, _http: IHttp, persis: IPersistence, modify: IModify): Promise<IUIKitResponse> {
    const data = context.getInteractionData()
    const responder = context.getInteractionResponder()
    if (!data.view.id.startsWith(FORM_VIEW)) return responder.successResponse()
    const msgId = data.view.id.slice(FORM_VIEW.length)
    const bot = await botUser(read)
    if (!bot) return responder.errorResponse()
    const p = ports(read, modify, persis, bot)
    const question = await p.store.get(msgId)
    if (question) await answer(p, msgId, formValue(question.options, data.view.state), data.user)
    return responder.successResponse()
  }
}
