// A field's help text, read the way it is written in the schema: blank lines part paragraphs, line breaks stay, `backticks` mark code.
export type Span = { code: boolean; text: string }
export type Line = Span[]
export type Paragraph = Line[]

export function parseHelp(text: string): Paragraph[] {
  return text
    .split(/\n[ \t]*\n/)
    .map(paragraph => paragraph.split("\n").filter(line => line.trim() !== "").map(parseLine))
    .filter(paragraph => paragraph.length > 0)
}

// As in Markdown, a run of n backticks closes only at the next run of exactly n, so ``a `b` c`` holds single backticks; an unclosed run is plain text.
export function parseLine(line: string): Line {
  const spans: Line = []
  let plain = ""
  let at = 0
  while (at < line.length) {
    const open = /`+/.exec(line.slice(at))
    if (!open) break
    const start = at + open.index
    const fence = open[0]
    const end = closingAt(line, start + fence.length, fence.length)
    if (end === undefined) {
      plain += line.slice(at, start + fence.length)
      at = start + fence.length
      continue
    }
    plain += line.slice(at, start)
    if (plain) spans.push({ code: false, text: plain })
    plain = ""
    spans.push({ code: true, text: trimPadding(line.slice(start + fence.length, end)) })
    at = end + fence.length
  }
  plain += line.slice(at)
  if (plain) spans.push({ code: false, text: plain })

  return spans
}

function closingAt(line: string, from: number, length: number): number | undefined {
  const runs = /`+/g
  runs.lastIndex = from
  for (let m = runs.exec(line); m; m = runs.exec(line)) {
    if (m[0].length === length) return m.index
  }

  return undefined
}

// The space that keeps a backtick off the fence, as in `` `x` ``, isn't part of the code.
function trimPadding(code: string): string {
  return code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "" ? code.slice(1, -1) : code
}
