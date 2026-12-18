import { Check, MessageCircleQuestion, PenLine } from "lucide-react"
import { Markdown } from "../NodeLogView.tsx"
import type { QuestionProps } from "./types.ts"

export function Question({ question, answer, onAnswer, promptRef, onSomethingElse, disabled }: QuestionProps) {
  function somethingElse() {
    promptRef?.current?.focus()
    onSomethingElse?.()
  }

  return (
    <div className="flex flex-col gap-2 rounded-box border border-primary/30 bg-primary/5 p-2.5" data-question={question.id}>
      <div className="flex gap-2">
        <MessageCircleQuestion size={14} aria-hidden className="mt-0.5 shrink-0 text-primary" />
        <Markdown text={question.text} />
      </div>
      {answer !== undefined
        ? <span className="badge badge-sm badge-primary badge-soft gap-1 self-end"><Check size={10} aria-hidden />{answer}</span>
        : (
          <div className="flex flex-wrap gap-1" role="group" aria-label="Answers">
            {question.choices?.map(choice => (
              <button key={choice} type="button" onClick={() => onAnswer(choice)} disabled={disabled} className="btn btn-outline btn-primary btn-xs">{choice}</button>
            ))}
            <button type="button" onClick={somethingElse} disabled={disabled} className="btn btn-ghost btn-xs"><PenLine size={12} aria-hidden />Something else…</button>
          </div>
        )}
    </div>
  )
}
