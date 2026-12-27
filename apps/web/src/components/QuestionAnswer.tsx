import type { RefObject } from "react"
import { MessageCircleQuestion } from "lucide-react"
import type { HumanAnswer } from "@fl0/graph"
import type { Question as Asked } from "../lib/questions.ts"
import { AnswerControls } from "./AnswerControls.tsx"
import { Question } from "./chat/index.ts"
import { Markdown } from "./NodeLogView.tsx"

type Props = {
  q: Asked
  id: string
  values: Record<string, string>
  onValue: (name: string, value: string) => void
  onSend: (answer: HumanAnswer) => void
  sending: boolean
  promptRef: RefObject<HTMLTextAreaElement | null>
  onSomethingElse: () => void
}
// The answer controls from the chat kit: choices as the kit's Question; a pick or form as AnswerControls in the same box; free text as the question alone.
export function QuestionAnswer({ q, id, values, onValue, onSend, sending, promptRef, onSomethingElse }: Props) {
  if (q.options?.kind === "choice") {
    return <Question question={{ id, text: q.question, choices: q.options.choices }} onAnswer={onSend} disabled={sending} promptRef={promptRef} onSomethingElse={onSomethingElse} />
  }

  return (
    <div className="flex flex-col gap-2 rounded-box border border-primary/30 bg-primary/5 p-2.5" data-question={id}>
      <div className="flex gap-2">
        <MessageCircleQuestion size={14} aria-hidden className="mt-0.5 shrink-0 text-primary" />
        <Markdown text={q.question} />
      </div>
      {q.options && <AnswerControls q={q} small={false} values={values} onValue={onValue} onSend={onSend} sending={sending} />}
    </div>
  )
}
