// The parts of a chat with Claude, modelled on prompt-kit's and drawn in fl0's theme: data and callbacks come in as props.
export type * from "./types.ts"

/** A scrolling column that stays at the bottom as content arrives, unless the person has scrolled up; then a button takes them back. */
export { ChatContainer } from "./ChatContainer.tsx"

/** One turn: the person's in a bubble on the right, Claude's as markdown on the left. */
export { Message } from "./Message.tsx"

/** An auto-growing textarea: Enter sends, Shift+Enter breaks the line; send becomes stop while working; controls sit on its bottom row. */
export { PromptInput } from "./PromptInput.tsx"

/** A compact select of the Claude models, by short name. */
export { ModelSelect } from "./ModelSelect.tsx"

/** What is being done, each step running, done or failed with an optional detail; folds to one line once all are done. */
export { Steps, Step } from "./Steps.tsx"

/** Claude's plan in its own words: open while it streams, folded once it ends. */
export { Reasoning } from "./Reasoning.tsx"

/** A quiet "working" line for when nothing else shows; TextShimmer is its shimmering text on its own. */
export { Loader, TextShimmer } from "./Loader.tsx"

/** Claude's question with its choices as buttons and "something else…"; shows the answer once given. */
export { Question } from "./Question.tsx"

/** Chips for starter prompts and quick refinements; one chip, or a row of them. */
export { PromptSuggestion, PromptSuggestions } from "./PromptSuggestion.tsx"

/** A generated Flow: name, summary, nodes by type, issues, and Accept / Discard. */
export { FlowResult } from "./FlowResult.tsx"

/** An error in plain words with a retry button. */
export { ErrorNote } from "./ErrorNote.tsx"

/** "Was this helpful?" with thumbs up, down and close. */
export { FeedbackBar } from "./FeedbackBar.tsx"
