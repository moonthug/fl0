import { isValidElement, type ReactElement, type ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"
import type { Question } from "../lib/questions.ts"
import { AnswerControls } from "./AnswerControls.tsx"

type Props = { className?: string; checked?: boolean; onClick?: () => void; onChange?: (e: { target: { value: string } }) => void; children?: ReactNode; value?: string }

// Every host element the controls draw, calling function components on the way; no DOM needed as they hold no hooks.
function elements(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Props>(node)) return []
  if (typeof node.type === "function") return elements((node.type as (p: unknown) => ReactNode)(node.props))

  return [node, ...elements(node.props.children)]
}
const text = (node: ReactNode): string => (Array.isArray(node) ? node.map(text).join("") : isValidElement<Props>(node) ? text(node.props.children) : node == null || typeof node === "boolean" ? "" : String(node))

const question = (options: Question["options"]): Question => ({ runId: "r", nodeId: "ask", question: "Ship?", until: "", asks: [], ...(options && { options }) })

describe("AnswerControls", () => {
  it("draws a button per choice, and clicking one sends that choice", () => {
    const onSend = vi.fn()
    const els = elements(<AnswerControls q={question({ kind: "choice", choices: ["ship", "hold"] })} small values={{}} onValue={() => {}} onSend={onSend} sending={false} />)
    const buttons = els.filter(e => e.type === "button")

    expect(buttons.map(b => text(b))).toEqual(["ship", "hold"])
    expect(buttons[0]!.props.className).toBe("btn btn-sm btn-neutral")
    buttons[1]!.props.onClick!()
    expect(onSend).toHaveBeenCalledWith("hold")
  })

  it("draws a select for a field with choices and a text input for one without, and sends the form by field name", () => {
    const onSend = vi.fn()
    const onValue = vi.fn()
    const q = question({ kind: "form", fields: [{ name: "env", label: "Env", choices: ["dev", "prod"] }, { name: "note", label: "Note" }] })
    const els = elements(<AnswerControls q={q} small={false} values={{ note: "x" }} onValue={onValue} onSend={onSend} sending={false} />)

    const select = els.find(e => e.type === "select")!
    expect(els.filter(e => e.type === "option").map(o => text(o))).toEqual(["dev", "prod"])
    expect(els.find(e => e.type === "input")!.props.value).toBe("x")
    select.props.onChange!({ target: { value: "prod" } })
    expect(onValue).toHaveBeenCalledWith("env", "prod")
    els.find(e => e.type === "button" && text(e) === "Submit")!.props.onClick!()
    expect(onSend).toHaveBeenCalledWith({ env: "dev", note: "x" })
  })

  it("opens a form holding each field's value, with its choice selected, and sends them unless changed", () => {
    const onSend = vi.fn()
    const q = question({ kind: "form", fields: [{ name: "go", label: "Go", choices: ["yes", "no"], value: "no" }, { name: "title", label: "Title", value: "Fix login" }] })
    const els = elements(<AnswerControls q={q} small={false} values={{}} onValue={() => {}} onSend={onSend} sending={false} />)

    expect(els.find(e => e.type === "select")!.props.value).toBe("no")
    expect(els.find(e => e.type === "input")!.props.value).toBe("Fix login")
    els.find(e => e.type === "button" && text(e) === "Submit")!.props.onClick!()
    expect(onSend).toHaveBeenCalledWith({ go: "no", title: "Fix login" })
  })

  it("draws a checkbox per choice of a pick, and Submit sends those ticked, maybe none", () => {
    const onSend = vi.fn()
    const onValue = vi.fn()
    const q = question({ kind: "pick", choices: ["Cap retries", "Fix the parser"] })
    const els = elements(<AnswerControls q={q} small={false} values={{ "Fix the parser": "yes" }} onValue={onValue} onSend={onSend} sending={false} />)

    const boxes = els.filter(e => e.type === "input")
    expect(boxes.map(b => [b.props.className, b.props.checked])).toEqual([["checkbox", false], ["checkbox", true]])
    boxes[0]!.props.onChange!({ target: { value: "" } })
    expect(onValue).toHaveBeenCalledWith("Cap retries", "yes")
    els.find(e => e.type === "button" && text(e) === "Submit")!.props.onClick!()
    expect(onSend).toHaveBeenCalledWith(["Fix the parser"])
  })

  it("draws the toast's checkboxes in the neutral colour, so box and tick show on its yellow", () => {
    const els = elements(<AnswerControls q={question({ kind: "pick", choices: ["a"] })} small values={{}} onValue={() => {}} onSend={() => {}} sending={false} />)

    expect(els.find(e => e.type === "input")!.props.className).toBe("checkbox checkbox-sm checkbox-neutral")
  })

  it("draws nothing for free text, which the modal's box takes", () => {
    expect(elements(<AnswerControls q={question(undefined)} small values={{}} onValue={() => {}} onSend={() => {}} sending={false} />)).toEqual([])
  })
})
