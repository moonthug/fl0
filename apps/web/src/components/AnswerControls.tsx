import { choicesOf, type HumanAnswer } from "@fl0/graph"
import { formAnswer, type Question } from "../lib/questions.ts"

type Props = {
  q: Question
  // Smaller, for the toast; full size in the modal.
  small: boolean
  // What's been typed or picked in a form so far, by field name.
  values: Record<string, string>
  onValue: (name: string, value: string) => void
  onSend: (answer: HumanAnswer) => void
  sending: boolean
}

// A choice question's buttons, a pick's checkboxes and Submit, or a form's fields and Submit; free text is the modal's own box. No hooks, so a test can call it.
export function AnswerControls({ q, small, values, onValue, onSend, sending }: Props) {
  if (q.options?.kind === "choice") {
    return (
      <div className="mt-2 flex flex-wrap gap-2">
        {q.options.choices.map(choice => (
          <button key={choice} type="button" className={small ? "btn btn-sm btn-neutral" : "btn btn-primary"} disabled={sending} onClick={() => onSend(choice)}>{choice}</button>
        ))}
      </div>
    )
  }
  if (q.options?.kind === "pick") {
    // A ticked choice's value is "yes"; the toast's yellow hides the default box, so it is neutral there.; the answer is the ticked choices in their order.
    const choices = q.options.choices as string[]
    return (
      <div className="mt-2 flex flex-col gap-2">
        {choices.map(choice => (
          <label key={choice} className="flex items-start gap-2">
            <input type="checkbox" className={small ? "checkbox checkbox-sm checkbox-neutral" : "checkbox"} checked={values[choice] === "yes"} onChange={() => onValue(choice, values[choice] === "yes" ? "" : "yes")} />
            <span className={small ? "text-xs" : "text-sm"}>{choice}</span>
          </label>
        ))}
        <button type="button" className={small ? "btn btn-sm btn-neutral self-end" : "btn btn-primary self-end"} disabled={sending} onClick={() => onSend(choices.filter(c => values[c] === "yes"))}>Submit</button>
      </div>
    )
  }
  if (q.options?.kind !== "form") return null
  const { fields } = q.options

  return (
    <div className="mt-2 flex flex-col gap-2">
      {fields.map(f => (
        <label key={f.name} className="flex flex-col gap-1">
          <span className={small ? "text-xs" : "text-sm"}>{f.label || f.name}</span>
          {choicesOf(f) ? (
            <select className={small ? "select select-sm w-full" : "select w-full"} value={values[f.name] ?? f.value ?? choicesOf(f)![0]} onChange={e => onValue(f.name, e.target.value)}>
              {choicesOf(f)!.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          ) : (
            <input className={small ? "input input-sm w-full" : "input w-full"} value={values[f.name] ?? f.value ?? ""} onChange={e => onValue(f.name, e.target.value)} />
          )}
        </label>
      ))}
      <button type="button" className={small ? "btn btn-sm btn-neutral self-end" : "btn btn-primary self-end"} disabled={sending} onClick={() => onSend(formAnswer(fields, values))}>Submit</button>
    </div>
  )
}
