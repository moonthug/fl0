// @vitest-environment happy-dom
import { act, useState, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { Flow } from "@fl0/graph"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ChatContainer, FlowResult, Message, PromptInput, Question, Reasoning, Steps, type StepItem } from "./index.ts"
import { Showcase } from "./Showcase.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let unmount = () => {}
afterEach(() => { unmount(); vi.restoreAllMocks() })

function render(ui: ReactNode) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(ui))
  unmount = () => { act(() => root.unmount()); host.remove() }

  return { host, rerender: (next: ReactNode) => act(() => root.render(next)) }
}

const button = (host: Element, name: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes(name) || b.getAttribute("aria-label") === name)

function press(el: Element, key: string, shiftKey = false) {
  act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true })) })
}

describe("PromptInput", () => {
  it("sends on Enter but not on Shift+Enter", () => {
    const onSubmit = vi.fn()
    const { host } = render(<PromptInput value="a Flow that triages tickets" onChange={() => {}} onSubmit={onSubmit} />)
    const box = host.querySelector("textarea")!

    press(box, "Enter", true)
    expect(onSubmit).not.toHaveBeenCalled()

    press(box, "Enter")
    expect(onSubmit).toHaveBeenCalledOnce()
  })

  it("won't send nothing, or while working", () => {
    const onSubmit = vi.fn()
    const { host, rerender } = render(<PromptInput value="  " onChange={() => {}} onSubmit={onSubmit} />)
    press(host.querySelector("textarea")!, "Enter")
    expect(button(host, "Send")!.disabled).toBe(true)

    rerender(<PromptInput value="go" onChange={() => {}} onSubmit={onSubmit} working onStop={() => {}} />)
    press(host.querySelector("textarea")!, "Enter")

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("shows stop in place of send while working, and stop calls onStop", () => {
    const onStop = vi.fn()
    const { host } = render(<PromptInput value="go" onChange={() => {}} onSubmit={() => {}} working onStop={onStop} />)

    expect(button(host, "Send")).toBeUndefined()
    act(() => button(host, "Stop")!.click())

    expect(onStop).toHaveBeenCalledOnce()
  })

  it("counts characters only near the limit", () => {
    const { host, rerender } = render(<PromptInput value="short" onChange={() => {}} onSubmit={() => {}} maxLength={10} />)
    expect(host.textContent).not.toContain("/10")

    rerender(<PromptInput value="almost 10" onChange={() => {}} onSubmit={() => {}} maxLength={10} />)

    expect(host.textContent).toContain("9/10")
  })
})

describe("Question", () => {
  const question = { id: "q", text: "Where should a person approve it?", choices: ["On the canvas", "In a chat room"] }

  it("reports the choice clicked", () => {
    const onAnswer = vi.fn()
    const { host } = render(<Question question={question} onAnswer={onAnswer} />)

    act(() => button(host, "In a chat room")!.click())

    expect(onAnswer).toHaveBeenCalledWith("In a chat room")
  })

  it("focuses the prompt for something else", () => {
    function Both() {
      const [value, setValue] = useState("")
      const ref = { current: null as HTMLTextAreaElement | null }

      return <><Question question={question} onAnswer={() => {}} promptRef={ref} /><PromptInput value={value} onChange={setValue} onSubmit={() => {}} inputRef={ref} /></>
    }
    const { host } = render(<Both />)

    act(() => button(host, "Something else")!.click())

    expect(document.activeElement).toBe(host.querySelector("textarea"))
  })

  it("shows the answer in place of the choices once answered", () => {
    const { host } = render(<Question question={question} answer="On the canvas" onAnswer={() => {}} />)

    expect(host.querySelectorAll("button")).toHaveLength(0)
    expect(host.textContent).toContain("On the canvas")
  })
})

describe("Steps", () => {
  const steps = (status: StepItem["status"]): StepItem[] => [
    { id: "a", label: "Reading the adapters", status: "done" },
    { id: "b", label: "Checking the Flow", status, detail: "8 nodes" },
  ]

  it("lists each step while any is still running", () => {
    const { host } = render(<Steps steps={steps("running")} />)

    expect(host.querySelectorAll("li")).toHaveLength(2)
    expect(host.querySelector("li[data-status=running]")!.textContent).toContain("Checking the Flow")
  })

  it("folds to one line once all are done, and opens again on a click", () => {
    const { host, rerender } = render(<Steps steps={steps("running")} />)
    rerender(<Steps steps={steps("done")} />)

    expect(host.querySelectorAll("li")).toHaveLength(0)
    expect(host.textContent).toContain("2 steps done")

    act(() => button(host, "2 steps done")!.click())

    expect(host.querySelectorAll("li")).toHaveLength(2)
  })

  it("stays open with a failure's detail showing", () => {
    const { host } = render(<Steps steps={steps("failed")} />)

    expect(host.querySelector("li[data-status=failed] pre")!.textContent).toBe("8 nodes")
  })
})

describe("Reasoning", () => {
  it("is open while streaming and closes when the stream ends", () => {
    const { host, rerender } = render(<Reasoning text="First a trigger" streaming />)
    expect(host.textContent).toContain("First a trigger")

    rerender(<Reasoning text="First a trigger" streaming={false} />)

    expect(host.textContent).not.toContain("First a trigger")
    expect(host.querySelector("button")!.getAttribute("aria-expanded")).toBe("false")
  })
})

describe("ChatContainer", () => {
  // happy-dom lays nothing out, so the scroller's sizes are set by hand.
  function sized(host: Element, sizes: { scrollHeight: number; clientHeight: number }) {
    const el = host.querySelector<HTMLDivElement>("[data-chat-scroller]")!
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => sizes.scrollHeight })
    Object.defineProperty(el, "clientHeight", { configurable: true, get: () => sizes.clientHeight })

    return el
  }

  const chat = (n: number) => <ChatContainer>{Array.from({ length: n }, (_, i) => <Message key={i} from="user" text={`message ${i}`} />)}</ChatContainer>

  it("follows new content while at the bottom", () => {
    const { host, rerender } = render(chat(1))
    const el = sized(host, { scrollHeight: 1000, clientHeight: 200 })

    rerender(chat(2))

    expect(el.scrollTop).toBe(1000)
  })

  it("stays put once scrolled up, and offers a way back to the latest", () => {
    const sizes = { scrollHeight: 1000, clientHeight: 200 }
    const { host, rerender } = render(chat(1))
    const el = sized(host, sizes)
    el.scrollTop = 100
    act(() => { el.dispatchEvent(new Event("scroll")) })

    sizes.scrollHeight = 1400
    rerender(chat(2))
    expect(el.scrollTop).toBe(100)

    act(() => button(host, "Scroll to latest")!.click())

    expect(el.scrollTop).toBe(1400)
    expect(button(host, "Scroll to latest")).toBeUndefined()
  })
})

describe("FlowResult", () => {
  const flow = Flow.parse({
    id: "f",
    name: "Triage",
    version: 1,
    policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "a", type: "agent", label: "Sort", prompt: "", output: {}, x: 0, y: 0 },
      { id: "b", type: "agent", label: "Label", prompt: "", output: {}, x: 0, y: 0 },
    ],
    edges: [],
  })

  it("fires Accept and Discard", () => {
    const onAccept = vi.fn()
    const onDiscard = vi.fn()
    const { host } = render(<FlowResult flow={flow} issues={[]} summary="Sorts tickets." onAccept={onAccept} onDiscard={onDiscard} />)

    act(() => button(host, "Accept")!.click())
    act(() => button(host, "Discard")!.click())

    expect(onAccept).toHaveBeenCalledOnce()
    expect(onDiscard).toHaveBeenCalledOnce()
  })

  it("counts nodes by type and lists the issues on a click", () => {
    const issues = [{ path: "edges", message: "nothing connects" }]
    const { host } = render(<FlowResult flow={flow} issues={issues} summary="" onAccept={() => {}} onDiscard={() => {}} />)

    expect([...host.querySelectorAll("[aria-label='Nodes by type'] li")].map(li => li.textContent)).toEqual(["1trigger", "2agent"])
    expect(host.textContent).not.toContain("nothing connects")

    act(() => host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click())

    expect(host.textContent).toContain("nothing connects")
  })
})

describe("Showcase", () => {
  it("renders every part without throwing", () => {
    const { host } = render(<Showcase />)

    expect(host.querySelectorAll("section").length).toBeGreaterThan(8)
  })
})
