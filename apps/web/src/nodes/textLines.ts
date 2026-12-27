// The name's font, as NodeCard draws it: 13px semibold in the app's own sans.
const FONT = "600 13px ui-sans-serif, system-ui, sans-serif"
// Near a semibold letter's average, for where there is no canvas to measure with.
const LETTER = 7

let context: CanvasRenderingContext2D | null | undefined
const widths = new Map<string, number>()

function widthOf(text: string): number {
  const known = widths.get(text)
  if (known !== undefined) return known
  if (context === undefined) context = typeof document === "undefined" ? null : document.createElement("canvas").getContext?.("2d") ?? null
  if (context) context.font = FONT
  const width = context ? context.measureText(text).width : text.length * LETTER
  widths.set(text, width)

  return width
}

// How many lines a name wraps to in a width, as the browser breaks it: at spaces and after hyphens, and inside a word only when it is wider than a line.
export function linesOf(text: string, width: number): number {
  let lines = 1
  let line = ""

  for (const word of text.trim().split(/(?<=[\s-])/)) {
    if (widthOf((line + word).trimEnd()) <= width) {
      line += word
      continue
    }
    if (line) lines++
    const over = Math.ceil(widthOf(word.trimEnd()) / width) - 1
    lines += over
    // What is left of a broken word is taken to fill its line, so a Node is never too short for its name.
    line = word
  }

  return lines
}
