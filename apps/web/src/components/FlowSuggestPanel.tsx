import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { FilePlus2, PencilLine, RotateCcw, Sparkles, Square, X } from "lucide-react"
import type { Exchange } from "../lib/flowSuggest.ts"
import type { FlowSuggest } from "../lib/useFlowSuggest.ts"
import {
  ChatContainer, ErrorNote, FlowResult, Loader, Message, ModelSelect, PromptInput, PromptSuggestions, Question, Reasoning, Steps,
} from "./chat/index.ts"

// Whether an accepted Flow replaces the one open, as one undoable change, or starts a new unsaved one.
export type SuggestTarget = "change" | "new"

type Props = {
  suggest: FlowSuggest
  target: SuggestTarget
  // Undefined when there is nothing open worth changing, so only "new" is offered.
  onTarget?(target: SuggestTarget): void
  // The open Flow's name, for the toggle.
  current: string
  onAccept(): void
  onDiscard(): void
  onClose(): void
}

const STARTERS = [
  "When a pull request is opened, run the tests and comment the result",
  "Label each new issue, then ask a person to confirm",
  "Nightly: update dependencies, open a PR if the build passes",
  "When a ticket is Ready, draft a fix and have it reviewed",
]

// What each quick-refinement chip asks for in full.
const REFINEMENTS: Record<string, string> = {
  "Simpler": "Make it simpler: fewer nodes, same job.",
  "Add a human approval": "Add a human approval before anything is changed or published.",
  "Add a test gate": "Add a gate that runs the tests and stops the Flow if they fail.",
  "Explain it": "Explain how this Flow works, node by node, without changing it.",
}

// The chat beside the canvas that builds a Flow with Claude: ask, answer its questions, watch it work, then accept, discard or refine.
export function FlowSuggestPanel({ suggest, target, onTarget, current, onAccept, onDiscard, onClose }: Props) {
  const { state, question } = suggest
  const [draft, setDraft] = useState("")
  // What became of each proposal, by its exchange's place, so its card shows a badge instead of buttons.
  const [decided, setDecided] = useState<Map<number, "accepted" | "discarded">>(new Map())
  const input = useRef<HTMLTextAreaElement>(null)
  const empty = state.exchanges.length === 0

  useEffect(() => input.current?.focus(), [])

  function submit(text = draft) {
    if (!text.trim() || state.working) return
    suggest.send(text.trim())
    setDraft("")
  }

  function decide(at: number, how: "accepted" | "discarded") {
    setDecided(d => new Map(d).set(at, how))
    if (how === "accepted") onAccept()
    else onDiscard()
  }

  function startOver() {
    suggest.reset()
    setDecided(new Map())
    onDiscard()
    input.current?.focus()
  }

  return (
    <aside className="flex w-[28rem] shrink-0 flex-col border-l border-base-300 bg-base-200" aria-label="Generate a Flow">
      <header className="flex items-center gap-2 border-b border-base-300 px-4 py-2">
        <Sparkles size={16} className="text-primary" aria-hidden />
        <h2 className="flex-1 text-sm font-semibold">Generate a Flow</h2>
        {!empty && (
          <button type="button" className="btn btn-ghost btn-xs btn-square" onClick={startOver} disabled={state.working} title="Start over" aria-label="Start over">
            <RotateCcw size={14} aria-hidden />
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-xs btn-square" onClick={onClose} title="Close" aria-label="Close">
          <X size={14} aria-hidden />
        </button>
      </header>

      <ChatContainer label="Conversation" className="min-h-0 flex-1">
        {empty
          ? (
            <div className="flex flex-col gap-4 p-4">
              {onTarget && <TargetToggle target={target} onTarget={onTarget} current={current} />}
              <PromptSuggestions label="Ideas" suggestions={STARTERS} onPick={text => submit(text)} />
            </div>
          )
          : (
            <div className="flex flex-col gap-3 p-4">
              {state.exchanges.map((x, i) => (
                <ExchangeView
                  key={i}
                  exchange={x}
                  // An answer to the question before shows in that question, not again as a message.
                  answered={!!state.exchanges[i - 1]?.question && !state.exchanges[i - 1]?.error}
                  answer={x.question ? state.exchanges[i + 1]?.ask : undefined}
                  open={question !== undefined && i === state.exchanges.length - 1}
                  live={!!x.proposal && x.proposal === state.proposal}
                  decided={decided.get(i)}
                  working={state.working}
                  onAnswer={text => question && suggest.answer(question.id, text)}
                  onSomethingElse={() => input.current?.focus()}
                  onRetry={() => submit(x.ask)}
                  onDecide={how => decide(i, how)}
                  onRefine={text => suggest.refine(text)}
                  promptRef={input}
                />
              ))}
            </div>
          )}
      </ChatContainer>

      <div className="border-t border-base-300 p-3">
        <PromptInput
          label="Describe the Flow"
          inputRef={input}
          value={draft}
          onChange={setDraft}
          onSubmit={() => submit()}
          onStop={suggest.stop}
          working={state.working}
          placeholder={question ? "Answer, or say something else…" : state.proposal ? "Ask for changes…" : "Describe the Flow you want…"}
          controls={<ModelSelect value={suggest.model} onChange={suggest.setModel} disabled={state.working} />}
        />
      </div>
    </aside>
  )
}

function TargetToggle({ target, onTarget, current }: { target: SuggestTarget; onTarget(t: SuggestTarget): void; current: string }) {
  const option = (value: SuggestTarget, icon: ReactNode, text: string, title: string) => (
    <button
      type="button"
      className={`btn btn-xs join-item ${target === value ? "btn-soft btn-primary" : "btn-ghost"}`}
      aria-pressed={target === value}
      title={title}
      onClick={() => onTarget(value)}
    >
      {icon}<span className="max-w-40 truncate">{text}</span>
    </button>
  )

  return (
    <div className="join" role="group" aria-label="What to generate">
      {option("change", <PencilLine size={12} aria-hidden />, `Change ${current}`, "Change the open Flow, as one step you can undo")}
      {option("new", <FilePlus2 size={12} aria-hidden />, "New Flow", "Start a new, unsaved Flow")}
    </div>
  )
}

type ExchangeProps = {
  exchange: Exchange
  answered: boolean
  answer?: string
  open: boolean
  live: boolean
  decided?: "accepted" | "discarded"
  working: boolean
  onAnswer(text: string): void
  onSomethingElse(): void
  onRetry(): void
  onDecide(how: "accepted" | "discarded"): void
  onRefine(text: string): void
  promptRef: RefObject<HTMLTextAreaElement | null>
}

function ExchangeView({ exchange: x, answered, answer, open, live, decided, working, onAnswer, onSomethingElse, onRetry, onDecide, onRefine, promptRef }: ExchangeProps) {
  // Words that lead up to a question or a Flow are its reasoning; words that end the exchange alone are the answer.
  const reasoning = !x.done || !!x.question || !!x.proposal
  const quiet = !x.done && x.steps.length === 0 && !x.text

  return (
    <>
      {!answered && <Message from="user" text={x.ask} />}
      {x.steps.length > 0 && <Steps steps={x.steps} />}
      {x.text && (reasoning ? <Reasoning text={x.text} streaming={!x.done} label="Plan" /> : <Message from="assistant" text={x.text} />)}
      {quiet && <Loader label="Thinking" />}
      {x.question && (
        <Question
          question={x.question}
          answer={answer}
          onAnswer={onAnswer}
          promptRef={promptRef}
          onSomethingElse={onSomethingElse}
          disabled={!open || working}
        />
      )}
      {x.proposal && (
        <>
          <FlowResult
            {...x.proposal}
            decided={decided}
            disabled={!live || working}
            onAccept={() => onDecide("accepted")}
            onDiscard={() => onDecide("discarded")}
          />
          {live && !decided && (
            <PromptSuggestions label="Refine" suggestions={Object.keys(REFINEMENTS)} onPick={text => onRefine(REFINEMENTS[text]!)} disabled={working} />
          )}
        </>
      )}
      {x.error && <ErrorNote message={x.error} onRetry={working ? undefined : onRetry} />}
      {x.stopped && <span className="badge badge-ghost badge-sm gap-1 self-start"><Square size={10} aria-hidden />stopped</span>}
    </>
  )
}
