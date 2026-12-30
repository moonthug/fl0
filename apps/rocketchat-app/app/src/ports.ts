// What the handlers need from Rocket.Chat, so they can be tested without the Apps-Engine.
export type Options = { kind: "choice"; choices: string[] } | { kind: "form"; fields: { name: string; label: string; choices?: string[]; value?: string }[] }
export type Value = string | Record<string, string>
export type Block = Record<string, unknown>

// Kept in the App's persistence under the question's message id.
export interface Question {
  roomId: string
  question: string
  options: Options
  answered: boolean
}

export interface Person {
  id: string
  username: string
  name?: string
}

export interface Ports {
  store: { get(msgId: string): Promise<Question | undefined>; set(msgId: string, question: Question): Promise<void> }
  // A #name or a room id, to the room's id; undefined when there's no such room.
  room(ref: string): Promise<string | undefined>
  // Posts as the bot and returns the new message's id.
  post(message: { roomId: string; text: string; blocks: Block[]; threadId?: string }): Promise<string>
  update(msgId: string, message: { text: string; blocks: Block[] }): Promise<void>
}

export interface Reply {
  status: number
  content?: unknown
}
