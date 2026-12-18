import type { ReactNode, RefObject } from "react"
import type { ClaudeModel, Flow, FlowSuggestEvent, Issue } from "@fl0/graph"

type EventOf<T extends FlowSuggestEvent["type"]> = Extract<FlowSuggestEvent, { type: T }>

// A step as the server reports it, without the event's type tag.
export type StepItem = Omit<EventOf<"step">, "type">
export type StepStatus = StepItem["status"]

// A question as the server asks it, without the event's type tag.
export type QuestionItem = Omit<EventOf<"question">, "type">

// A generated Flow as the server sends it, without the event's type tag.
export type FlowResultItem = Omit<EventOf<"flow">, "type">

export type ChatContainerProps = {
  children: ReactNode
  // The accessible name of the conversation.
  label?: string
  className?: string
}

export type MessageProps = {
  from: "user" | "assistant"
  // Markdown for the assistant, plain text for the person.
  text: string
  // Extra content under the text, such as a FeedbackBar.
  children?: ReactNode
}

export type PromptInputProps = {
  value: string
  onChange(value: string): void
  // Enter or the send button, with something typed and nothing working.
  onSubmit(): void
  // The stop button, shown in place of send while working.
  onStop?(): void
  working?: boolean
  disabled?: boolean
  placeholder?: string
  // Defaults to the server's limit on one message.
  maxLength?: number
  // Shown on the bottom row, left of the send button: the ModelSelect goes here.
  controls?: ReactNode
  inputRef?: RefObject<HTMLTextAreaElement | null>
  label?: string
}

export type ModelSelectProps = {
  value: ClaudeModel
  onChange(model: ClaudeModel): void
  disabled?: boolean
}

export type StepsProps = { steps: StepItem[] }
export type StepProps = { step: StepItem }

export type ReasoningProps = {
  text: string
  // Open while true; closes once when it turns false.
  streaming: boolean
  label?: string
}

export type LoaderProps = { label?: string }
export type TextShimmerProps = { children: ReactNode; className?: string }

export type QuestionProps = {
  question: QuestionItem
  // The answer given, once there is one: the choices give way to it.
  answer?: string
  onAnswer(answer: string): void
  // "Something else…": the prompt input is focused, then this is called.
  promptRef?: RefObject<HTMLTextAreaElement | null>
  onSomethingElse?(): void
  disabled?: boolean
}

export type PromptSuggestionProps = {
  text: string
  onPick(text: string): void
  // Part of the text to stand out, such as what the person has typed so far.
  highlight?: string
  disabled?: boolean
}

export type PromptSuggestionsProps = {
  suggestions: string[]
  onPick(text: string): void
  label?: string
  disabled?: boolean
}

export type FlowResultProps = FlowResultItem & {
  onAccept(): void
  onDiscard(): void
  // Once decided, the buttons give way to a badge.
  decided?: "accepted" | "discarded"
  disabled?: boolean
}

export type ErrorNoteProps = {
  message: string
  onRetry?(): void
}

export type FeedbackBarProps = {
  title?: string
  onHelpful(): void
  onNotHelpful(): void
  onClose?(): void
}

export type { Flow, Issue }
