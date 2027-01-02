import { choicesOf, type HumanOptions } from "@fl0/graph"

// How to answer, for a channel that takes a typed reply; a form's fields go by name, as readReply reads them.
export function optionsText(options: HumanOptions | undefined): string {
  if (!options) return ""
  if (options.kind === "choice") return `Reply with one of: ${options.choices.join(", ")}\n\n`
  if (options.kind === "pick") return `Reply with the numbers you approve, such as \`1, 3\`, or \`none\`:\n${(options.choices as string[]).map((c, i) => `${i + 1}. ${c}`).join("\n")}\n\n`
  const line = (f: Extract<HumanOptions, { kind: "form" }>["fields"][number]) =>
    `- ${f.name}${f.label && f.label !== f.name ? `: ${f.label}` : ""}${choicesOf(f) ? `${f.label && f.label !== f.name ? "," : ":"} one of: ${choicesOf(f)!.join(", ")}` : ""}${f.value !== undefined ? ` (now: ${f.value})` : ""}`
  const keep = options.fields.some(f => f.value !== undefined) ? `${KEEP}\n` : ""

  return `Reply with one line per field, as name: value\n${options.fields.map(line).join("\n")}\n${keep}\n`
}

const KEEP = "Reply `ok` to keep these, or send only the fields you change."

// Said back on a typed reply that readReply refused; the question stays open.
export const couldNotRead = (problem: string, options?: HumanOptions) =>
  `Couldn't read that: ${problem}. ${options?.kind === "pick" ? "Reply with the numbers you approve, such as `1, 3`, or `none`." : `Reply with one line per field, as name: value.${options?.kind === "form" && options.fields.some(f => f.value !== undefined) ? ` ${KEEP}` : ""}`}`
