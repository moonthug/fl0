import { Columns2, Rows2 } from "lucide-react"
import { useState } from "react"
import type { TextHunk, TextLine } from "@fl0/graph"

// Full class strings, so Tailwind sees them whole.
const LINE: Record<TextLine["op"], string> = {
  same: "",
  add: "bg-success/10",
  del: "bg-error/10",
}
const SIGN: Record<TextLine["op"], string> = { same: " ", add: "+", del: "−" }
const SIGN_CLASS: Record<TextLine["op"], string> = { same: "opacity-40", add: "text-success", del: "text-error" }
const MARK: Record<TextLine["op"], string> = {
  same: "",
  add: "rounded-sm bg-success/30 text-base-content",
  del: "rounded-sm bg-error/30 text-base-content",
}

type Numbered = TextLine & { before?: number; after?: number }

// Each line of a hunk with the line it is on either side.
function numbered(hunk: TextHunk): Numbered[] {
  let before = hunk.beforeStart
  let after = hunk.afterStart

  return hunk.lines.map(l => ({ ...l, ...(l.op !== "add" && { before: before++ }), ...(l.op !== "del" && { after: after++ }) }))
}

// The line's text with each changed range in a <mark>.
function Text({ line }: { line: TextLine }) {
  if (!line.changed?.length) return <>{line.text}</>
  const parts: React.ReactNode[] = []
  let at = 0
  for (const { start, end } of line.changed) {
    if (start > at) parts.push(line.text.slice(at, start))
    parts.push(<mark key={start} className={MARK[line.op]}>{line.text.slice(start, end)}</mark>)
    at = end
  }
  parts.push(line.text.slice(at))

  return <>{parts}</>
}

const NUM = "w-8 select-none px-1 text-right align-top opacity-40"

// A text field's hunks from diffFlows, drawn as they are: nothing is diffed again here.
export function TextDiff({ hunks }: { hunks: TextHunk[] }) {
  const [split, setSplit] = useState(false)

  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label="Layout" className="join self-end">
        <button type="button" aria-label="Unified" title="Unified" aria-pressed={!split} className={split ? "join-item btn btn-xs btn-ghost" : "join-item btn btn-xs btn-soft btn-primary"} onClick={() => setSplit(false)}><Rows2 size={12} /></button>
        <button type="button" aria-label="Split" title="Split" aria-pressed={split} className={split ? "join-item btn btn-xs btn-soft btn-primary" : "join-item btn btn-xs btn-ghost"} onClick={() => setSplit(true)}><Columns2 size={12} /></button>
      </div>
      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="w-full border-collapse font-mono text-xs leading-5">
          {hunks.map((hunk, i) => (
            <tbody key={i}>
              <tr><td colSpan={split ? 6 : 4} className="bg-base-200 px-2 opacity-60">@@ −{hunk.beforeStart},{hunk.beforeLines} +{hunk.afterStart},{hunk.afterLines} @@</td></tr>
              {split ? <SplitRows lines={numbered(hunk)} /> : numbered(hunk).map((l, j) => (
                <tr key={j} data-op={l.op} className={LINE[l.op]}>
                  <td data-line className={NUM}>{l.before ?? ""}</td>
                  <td data-line className={NUM}>{l.after ?? ""}</td>
                  <td className={`w-4 select-none text-center ${SIGN_CLASS[l.op]}`}>{SIGN[l.op]}</td>
                  <td className="whitespace-pre-wrap break-words pr-2"><Text line={l} /></td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </div>
  )
}

// Deleted lines beside the added lines that replaced them; a context line on both sides.
function SplitRows({ lines }: { lines: Numbered[] }) {
  const rows: [Numbered | undefined, Numbered | undefined][] = []
  let i = 0
  while (i < lines.length) {
    if (lines[i]!.op === "same") { rows.push([lines[i], lines[i]]); i++; continue }
    const dels: Numbered[] = []
    const adds: Numbered[] = []
    while (i < lines.length && lines[i]!.op !== "same") (lines[i]!.op === "del" ? dels : adds).push(lines[i++]!)
    for (let n = 0; n < Math.max(dels.length, adds.length); n++) rows.push([dels[n], adds[n]])
  }

  const side = (l: Numbered | undefined, which: "before" | "after") => l
    ? <>
        <td data-line className={NUM}>{l[which]}</td>
        <td data-op={l.op === "same" ? undefined : l.op} className={`w-1/2 whitespace-pre-wrap break-words px-1 ${LINE[l.op]}`}><span className={SIGN_CLASS[l.op]}>{SIGN[l.op]}</span> <Text line={l} /></td>
      </>
    : <><td className={NUM} /><td className="w-1/2 bg-base-200/60" /></>

  return <>{rows.map(([del, add], j) => <tr key={j}>{side(del, "before")}{side(add, "after")}</tr>)}</>
}
