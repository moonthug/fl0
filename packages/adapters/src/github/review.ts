import { z } from "zod"

// What a reviewer found: on a line of the file's new version when it is about one.
export const Finding = z.object({
  file: z.string().nullish(),
  line: z.coerce.number().int().positive().nullish().catch(null),
  body: z.string().min(1),
})
export type Finding = z.infer<typeof Finding>

// fresh marks an image its own call uploaded, so a review shows this round's screenshots and not an earlier one's.
export const ReviewImage = z.object({ name: z.string(), url: z.string(), fresh: z.boolean() })
export type ReviewImage = z.infer<typeof ReviewImage>

export type ReviewInput = {
  name: string
  approved: boolean
  summary: string
  model?: string
  score?: string
  why?: string
  images: ReviewImage[]
  uploaded: boolean
}

export const IMAGE = /\.(png|jpe?g|gif|webp)$/i

const marker = (index: number) => `<!-- fl0:finding ${index} -->`
const fixedMarker = (id: string) => `<!-- fl0:fixed ${id} -->`
const FIXED = "Fixed in"

// The lines GitHub takes a comment on: those a patch adds or shows, by their number in the file's new version.
export function diffLines(patch: string): Set<number> {
  const lines = new Set<number>()
  let at = 0
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line)
    if (hunk) at = Number(hunk[1])
    else if (line.startsWith("+") || line.startsWith(" ")) lines.add(at++)
  }

  return lines
}

// One review as GitHub is sent it: each finding on its line, or else numbered in the body.
export class ReviewDraft {
  readonly comments: { path: string; line: number; side: "RIGHT"; body: string }[] = []
  readonly body: string
  // Each finding's number in the body, or undefined when it sits on its line.
  private readonly numbers: (number | undefined)[]

  constructor(private readonly input: ReviewInput, private readonly findings: Finding[], onDiff: (f: Finding) => boolean) {
    const notes: string[] = []
    this.numbers = findings.map((finding, index) => {
      if (onDiff(finding)) {
        this.comments.push({ path: finding.file!, line: finding.line!, side: "RIGHT", body: `${this.withImages(finding.body)}\n\n${marker(index)}` })

        return undefined
      }
      notes.push(`**${notes.length + 1}.** ${this.withImages(describeFinding(finding))}`)

      return notes.length
    })
    this.body = [...this.heading(), ...notes, ...this.otherImages()].filter(Boolean).join("\n\n")
  }

  // Ids a builder names what it fixed by: c<comment> has a thread to reply on, r<review>-<n> is the body's nth.
  identify(reviewId: number, comments: { id: number; body: string }[]): (Finding & { id?: string })[] {
    return this.findings.map((finding, index) => {
      const number = this.numbers[index]
      const comment = comments.find(c => c.body.includes(marker(index)))
      const id = number ? `r${reviewId}-${number}` : comment && `c${comment.id}`

      return { ...(id && { id }), ...finding }
    })
  }

  private heading(): string[] {
    const { name, approved, summary, model, score, why, uploaded } = this.input
    const by = [model && `\`${model}\``, score && `complexity ${score}/5`].filter(Boolean).join(", ")

    return [
      `**${approved ? "Approved" : "Changes needed"}** · ${name}`,
      by && `Reviewed by ${by}${why ? `: ${why}` : ""}`,
      summary.trim(),
      uploaded ? "" : "The screenshots couldn't be uploaded.",
    ].filter((part): part is string => Boolean(part))
  }

  private withImages(text: string): string {
    return [text.trim(), ...this.input.images.filter(i => names(text, i)).map(show)].join("\n\n")
  }

  private otherImages(): string[] {
    return this.input.images
      .filter(i => i.fresh && !this.findings.some(f => names(f.body, i)))
      .flatMap(i => [`**${i.name}**`, show(i)])
  }
}

export const describeFinding = ({ file, line, body }: Finding) => `${file ? `\`${file}\`${line ? ` line ${line}` : ""}: ` : ""}${body.trim()}`

// Findings as a list for a person or a later run to read, each with the id that gets it a reply once fixed.
export const listFindings = (findings: (Finding & { id?: string })[]) => findings.map(f => `- ${f.id ? `${f.id}: ` : ""}${describeFinding(f)}`).join("\n")

// The whole name, with or without its extension, so r1-save-2 doesn't also show r1-save.
function names(text: string, image: ReviewImage): boolean {
  const stem = image.name.replace(IMAGE, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

  return new RegExp(`(?<![\\w-])${stem}(?![\\w-])`).test(text)
}

const show = (i: ReviewImage) => `![${i.name}](${i.url})`

type PrComment = { id: number; body: string; in_reply_to_id?: number }

// What is left to say about fixed findings: ids this PR doesn't have, and those already answered, are dropped.
export function fixedReplies(fixed: string[], commit: string, on: { comments: PrComment[]; reviews: { id: number; html_url: string }[]; conversation: { body: string }[] }) {
  const ids = [...new Set(fixed)]
  const answered = new Set(on.comments.filter(c => c.body.startsWith(FIXED)).map(c => c.in_reply_to_id))

  const threads = ids.flatMap(id => {
    const commentId = Number(/^c(\d+)$/.exec(id)?.[1])
    const known = on.comments.some(c => c.id === commentId)

    return known && !answered.has(commentId) ? [{ id, commentId, body: `${FIXED} ${commit}.` }] : []
  })
  const notes = ids.flatMap(id => {
    const [, reviewId, number] = /^r(\d+)-(\d+)$/.exec(id) ?? []
    const review = on.reviews.find(r => r.id === Number(reviewId))
    if (!review || on.conversation.some(c => c.body.includes(fixedMarker(id)))) return []

    return [{ id, line: `- finding ${number} of [this review](${review.html_url}) ${fixedMarker(id)}` }]
  })
  const note = notes.length ? { ids: notes.map(n => n.id), body: `${FIXED} ${commit}:\n\n${notes.map(n => n.line).join("\n")}` } : undefined

  return { threads, note }
}
