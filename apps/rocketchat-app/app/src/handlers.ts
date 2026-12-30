import type { Block, Options, Person, Ports, Question, Reply, Value } from "./ports"

export const CHOOSE = "fl0.choose"
export const FORM = "fl0.form"
export const FORM_VIEW = "fl0.form:"
// Message customFields are refused unless an admin enables and widens Message_CustomFields, so the answer rides in this block's id.
export const ANSWER_BLOCK = "fl0.answer:"

const plain = (text: string) => ({ type: "plain_text", text, emoji: true })
const section = (text: string, blockId?: string): Block => ({ type: "section", ...(blockId && { blockId }), text: { type: "mrkdwn", text } })

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(s => typeof s === "string" && s.length > 0)

function parseOptions(v: unknown): Options | undefined {
  const o = v as { kind?: unknown; choices?: unknown; fields?: unknown } | undefined
  if (o?.kind === "choice" && strings(o.choices)) return { kind: "choice", choices: o.choices }
  if (o?.kind === "form" && Array.isArray(o.fields) && o.fields.length) {
    const fields = o.fields.map(f => f as { name?: unknown; label?: unknown; choices?: unknown; value?: unknown })
    const ok = fields.every(f => typeof f?.name === "string" && f.name && typeof f.label === "string" && (f.choices === undefined || strings(f.choices)))
    // A prefilled value that isn't text, or isn't one of a field's choices, is dropped rather than refusing the question.
    const valueOf = (f: (typeof fields)[number]) => (typeof f.value === "string" && (f.choices === undefined || (f.choices as string[]).includes(f.value)) ? { value: f.value } : {})
    if (ok) return { kind: "form", fields: fields.map(f => ({ name: f.name as string, label: f.label as string, ...(f.choices !== undefined && { choices: f.choices as string[] }), ...valueOf(f) })) }
  }
  return undefined
}

const bad = (error: string): Reply => ({ status: 400, content: { error } })

// POST /ask { room, question, options }: posts the question with its buttons as the bot.
export async function ask(ports: Ports, body: unknown): Promise<Reply> {
  const b = body as { room?: unknown; question?: unknown; options?: unknown } | undefined
  if (typeof b?.room !== "string" || !b.room) return bad("room must be a #name or a room id")
  if (typeof b.question !== "string" || !b.question.trim()) return bad("question must be text")
  const options = parseOptions(b.options)
  if (!options) return bad("options must be a choice with choices, or a form with fields")
  const roomId = await ports.room(b.room)
  if (!roomId) return { status: 404, content: { error: `no room ${b.room}` } }
  const buttons =
    options.kind === "choice"
      ? options.choices.map(choice => ({ type: "button", actionId: CHOOSE, value: choice, text: plain(choice) }))
      : [{ type: "button", actionId: FORM, value: "open", style: "primary", text: plain("Answer…") }]
  const msgId = await ports.post({ roomId, text: b.question, blocks: [section(b.question), { type: "actions", elements: buttons }] })
  await ports.store.set(msgId, { roomId, question: b.question, options, answered: false })
  return { status: 200, content: { roomId, msgId } }
}

// The modal a form's Answer button opens: a select for a field with choices, a text input otherwise, each holding its prefilled value.
export async function formView(ports: Ports, msgId: string) {
  const q = await ports.store.get(msgId)
  if (!q || q.answered || q.options.kind !== "form") return undefined
  return {
    id: `${FORM_VIEW}${msgId}`,
    title: plain(q.question.length > 24 ? `${q.question.slice(0, 23)}…` : q.question),
    submit: { type: "button", actionId: "submit", text: plain("Send") },
    close: { type: "button", actionId: "cancel", text: plain("Cancel") },
    blocks: q.options.fields.map(f => ({
      type: "input",
      blockId: f.name,
      label: plain(f.label || f.name),
      optional: !f.choices,
      element: f.choices
        ? { type: "static_select", actionId: f.name, placeholder: plain("Choose"), options: f.choices.map(c => ({ value: c, text: plain(c) })), ...(f.value !== undefined && { initialValue: f.value }) }
        : { type: "plain_text_input", actionId: f.name, ...(f.value !== undefined && { initialValue: f.value }) },
    })),
  }
}

// A submitted modal's state is { [blockId]: { [actionId]: value } }; a field it leaves out reads as its prefilled value, else "".
export function formValue(options: Options, state: unknown): Record<string, string> {
  const s = (state ?? {}) as Record<string, Record<string, unknown> | undefined>
  const fields = options.kind === "form" ? options.fields : []
  return Object.fromEntries(fields.map(f => [f.name, typeof s[f.name]?.[f.name] === "string" ? (s[f.name]![f.name] as string) : (f.value ?? "")]))
}

export const show = (value: Value) => (typeof value === "string" ? value : Object.entries(value).map(([k, v]) => `${k}: ${v}`).join(", "))

const allowed = (q: Question, value: Value) =>
  q.options.kind === "choice"
    ? typeof value === "string" && q.options.choices.includes(value)
    : typeof value === "object" && q.options.fields.every(f => !f.choices || f.choices.includes(value[f.name] ?? ""))

// A click or a form submit; the first one answers, and later ones, or any after /close, do nothing.
export async function answer(ports: Ports, msgId: string, value: Value, user: Person): Promise<boolean> {
  const q = await ports.store.get(msgId)
  if (!q || q.answered || !allowed(q, value)) return false
  // Marked before posting, so a second click meanwhile finds it answered.
  await ports.store.set(msgId, { ...q, answered: true })
  const by = user.name?.trim() || user.username
  const line = `✅ ${show(value)}, answered by ${by}`
  await ports.post({ roomId: q.roomId, threadId: msgId, text: line, blocks: [section(line, `${ANSWER_BLOCK}${JSON.stringify({ value, by })}`)] })
  await ports.update(msgId, { text: q.question, blocks: [section(q.question), { type: "context", elements: [{ type: "mrkdwn", text: line }] }] })
  return true
}

// The answer a bot reply carries, as the channel reads it.
export function readAnswerBlock(blocks: Block[] | undefined): { value: Value; by: string } | undefined {
  for (const b of blocks ?? []) {
    if (typeof b.blockId !== "string" || !b.blockId.startsWith(ANSWER_BLOCK)) continue
    try {
      return JSON.parse(b.blockId.slice(ANSWER_BLOCK.length))
    } catch {}
  }
  return undefined
}

// POST /close { roomId, msgId, note? }: fl0 has its answer elsewhere, so the buttons go.
export async function close(ports: Ports, body: unknown): Promise<Reply> {
  const b = body as { roomId?: unknown; msgId?: unknown; note?: unknown } | undefined
  if (typeof b?.roomId !== "string" || typeof b.msgId !== "string" || (b.note !== undefined && typeof b.note !== "string")) return bad("needs roomId, msgId and an optional note")
  const q = await ports.store.get(b.msgId)
  if (!q || q.roomId !== b.roomId) return { status: 404, content: { error: `no question ${b.msgId} in room ${b.roomId}` } }
  await ports.store.set(b.msgId, { ...q, answered: true })
  const note = (b.note as string | undefined)?.trim()
  await ports.update(b.msgId, { text: q.question, blocks: [section(q.question), ...(note ? [{ type: "context", elements: [{ type: "mrkdwn", text: note }] }] : [])] })
  return { status: 200, content: { ok: true } }
}
