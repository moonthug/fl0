import { z } from "zod"
import type { AskRef, ChannelDef } from "../adapter.ts"
import type { Plan } from "./plan.ts"
import type { RawActivity } from "./triggers.ts"

export interface ChannelOptions {
  intervalSec: number
  onError: (source: string, error: unknown) => void
}

const Config = z.object({ key: z.string().min(1) })

// Refs come back from the run's events as plain JSON, so they are parsed rather than trusted.
// `by` is fl0's own user on the board, so listening needn't find the question among the newest comments.
const Ref = z.object({ issueId: z.number(), commentId: z.number(), by: z.string().nullable() })
type Ref = z.infer<typeof Ref>

// Reads who posted a comment just made, for a server whose add_comment doesn't say.
async function authorOf(p: Plan, issueId: number, commentId: number): Promise<string | null> {
  const page = (await p.client.call("list_issue_activity", { issueId, filter: "comments", order: "desc", limit: 10 })) as { items: RawActivity[] }
  const comment = page.items.find(a => a.id === commentId)
  if (!comment) throw new Error(`itsaplan: could not read back comment ${commentId} on issue ${issueId}`)
  return comment.actorName
}

export const REPLY_HINT = "Reply on this ticket to answer."

// Asks on the ticket as a comment; the first later comment by someone other than fl0 answers it.
export function itsaplanChannel(plan: () => Promise<Plan>, options: ChannelOptions): ChannelDef<typeof Config> {
  return {
    config: Config,

    async ask({ question, config }) {
      const p = await plan()
      const { raw } = await p.issue(config.key)
      const comment = (await p.client.call("add_comment", { issueId: raw.id, body: `${question}\n\n${REPLY_HINT}` })) as {
        id: number; actorName?: string | null
      }
      return { issueId: raw.id, commentId: comment.id, by: comment.actorName ?? (await authorOf(p, raw.id, comment.id)) } satisfies Ref
    },

    listen(asks, answered) {
      const open = new Map<number, { raw: AskRef; ref: Ref }[]>()
      for (const raw of asks) {
        const ref = Ref.parse(raw)
        open.set(ref.issueId, [...(open.get(ref.issueId) ?? []), { raw, ref }])
      }
      let inFlight = false
      let stopped = false
      const tick = async () => {
        // A slow server must not stack polls on top of each other.
        if (inFlight || stopped) return
        inFlight = true
        try {
          const p = await plan()
          for (const [issueId, waiting] of open) {
            if (stopped) return
            const page = (await p.client.call("list_issue_activity", {
              issueId, filter: "comments", order: "desc", limit: 50,
            })) as { items: RawActivity[] }
            const oldestFirst = page.items.filter(a => a.kind === "comment").reverse()
            for (const ask of [...waiting]) {
              // Ids only grow and an edit keeps its comment's id, so a later id means a comment posted after the question.
              const answer = oldestFirst.find(a => a.id > ask.ref.commentId && a.actorName !== ask.ref.by)
              if (!answer || stopped) continue
              waiting.splice(waiting.indexOf(ask), 1)
              if (!waiting.length) open.delete(issueId)
              answered(ask.raw, answer.body ?? "", answer.actorName ?? "someone")
            }
          }
        } catch (error) {
          options.onError("channel", error)
        } finally {
          inFlight = false
        }
      }
      const timer = setInterval(tick, options.intervalSec * 1000)
      return () => {
        stopped = true
        clearInterval(timer)
      }
    },

    async close(raw, note) {
      const { issueId, commentId } = Ref.parse(raw)
      const p = await plan()
      await p.client.call("add_comment", { issueId, body: note, replyToId: commentId })
    },
  }
}
