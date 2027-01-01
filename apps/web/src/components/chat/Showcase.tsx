import { useRef, useState, type ReactNode } from "react"
import { DEFAULT_SUGGEST_MODEL, Flow, type ClaudeModel } from "@fl0/graph"
import { ChatContainer, ErrorNote, FeedbackBar, FlowResult, Loader, Message, ModelSelect, PromptInput, PromptSuggestion, PromptSuggestions, Question, Reasoning, Steps, TextShimmer, type StepItem } from "./index.ts"

const at = { x: 0, y: 0 }

// A neutral example Flow, so the showcase shows every badge without lifting values from a real one.
const flow = Flow.parse({
  id: "bug-to-pr",
  name: "Bug to pull request",
  version: 1,
  policy: { budgetUsd: 5 },
  nodes: [
    { id: "start", type: "trigger", label: "Ticket labelled bug", source: "manual", ...at },
    { id: "fix", type: "agent", label: "Fix the bug", prompt: "Fix the bug in PROJ-123 in acme/widgets.", output: {}, ...at },
    { id: "test", type: "script", label: "Run the tests", cmd: ["make", "test"], ...at },
    { id: "lint", type: "gate", label: "Lint", cmd: ["make", "lint"], ...at },
    { id: "big", type: "decision", label: "Large change?", mode: "expr", expr: "nodes.fix.output.files > 10", ...at },
    { id: "approve", type: "human", label: "Approve", channels: [{ type: "ui" }], question: "Ship it?", timeoutMin: 60, ...at },
    { id: "done", type: "end", label: "Merged", outcome: "succeeded", ...at },
    { id: "gave-up", type: "end", label: "Gave up", outcome: "failed", ...at },
  ],
  edges: [
    { id: "e1", from: { node: "start", port: "out" }, to: { node: "fix", port: "in" } },
    { id: "e2", from: { node: "fix", port: "out" }, to: { node: "test", port: "in" } },
    { id: "e3", from: { node: "test", port: "out" }, to: { node: "lint", port: "in" } },
    { id: "e4", from: { node: "lint", port: "pass" }, to: { node: "big", port: "in" } },
    { id: "e5", from: { node: "big", port: "yes" }, to: { node: "approve", port: "in" } },
    { id: "e6", from: { node: "approve", port: "answered" }, to: { node: "done", port: "in" } },
  ],
})

const issues = [
  { path: "nodes.big", message: "the no port leads nowhere" },
  { path: "nodes.gave-up", message: "no edge reaches this End" },
]

const running: StepItem[] = [
  { id: "read", label: "Reading the adapters", status: "done" },
  { id: "draft", label: "Drafting the Flow", status: "done", detail: "8 nodes, 6 edges" },
  { id: "check", label: "Checking the Flow", status: "running" },
]

const failed: StepItem[] = [
  { id: "read", label: "Reading the adapters", status: "done" },
  { id: "check", label: "Checking the Flow", status: "failed", detail: "nodes.fix.prompt: Required\nnodes.lint.cmd: must have at least 1 item" },
]

const done: StepItem[] = running.map(s => ({ ...s, status: "done" }))

const plan = "I'll start from a **manual trigger**, have an agent fix the bug, then:\n\n1. run `make test`\n2. gate on `make lint`\n3. ask a person before merging large changes"

const STARTERS = ["Triage new tickets and label them", "Fix a bug and open a pull request", "Review every pull request on acme/widgets"]
const REFINEMENTS = ["Make the review a human approval", "Add a retry on the tests", "Post the result to #builds"]

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold tracking-wide uppercase opacity-50">{title}</h2>
      {children}
    </section>
  )
}

const noop = () => {}

// Every chat part in every state with canned data, to check by eye.
export function Showcase() {
  const prompt = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState("")
  const [model, setModel] = useState<ClaudeModel>(DEFAULT_SUGGEST_MODEL)
  const [working, setWorking] = useState(false)
  const [answer, setAnswer] = useState<string>()
  const [decided, setDecided] = useState<"accepted" | "discarded">()
  const [extra, setExtra] = useState<string[]>([])
  const [streaming, setStreaming] = useState(true)

  function send() {
    setExtra([...extra, text])
    setText("")
  }

  return (
    <div className="mx-auto grid max-w-5xl gap-6 p-6 md:grid-cols-2">
      <Section title="Conversation">
        <div className="flex h-[36rem] flex-col rounded-box border border-base-300 bg-base-100">
          <ChatContainer className="flex-1">
            <PromptSuggestions suggestions={STARTERS} onPick={setText} label="Starters" />
            <Message from="user" text="When a ticket is labelled bug, fix it and open a pull request." />
            <Question question={{ id: "q1", text: "Where should a person approve the change?", choices: ["On the canvas", "In a chat room", "On the ticket"] }} answer={answer} onAnswer={setAnswer} promptRef={prompt} />
            {answer && <Message from="user" text={answer} />}
            <Reasoning text={plan} streaming={false} />
            <Steps steps={done} />
            <Message from="assistant" text="Here is a Flow that fixes the bug, runs the tests and lint, and asks before merging a **large** change.">
              <FeedbackBar onHelpful={noop} onNotHelpful={noop} onClose={noop} />
            </Message>
            <FlowResult flow={flow} issues={issues} summary="8 nodes: a fix, two checks, and an approval for large changes." onAccept={() => setDecided("accepted")} onDiscard={() => setDecided("discarded")} decided={decided} />
            <PromptSuggestions suggestions={REFINEMENTS} onPick={setText} label="Refinements" />
            {extra.map((m, i) => <Message key={i} from="user" text={m} />)}
            {working && <Loader />}
          </ChatContainer>
          <div className="p-2">
            <PromptInput value={text} onChange={setText} onSubmit={send} onStop={() => setWorking(false)} working={working} inputRef={prompt} controls={<ModelSelect value={model} onChange={setModel} />} />
          </div>
        </div>
        <div className="flex gap-1">
          <button type="button" className="btn btn-xs" onClick={() => setWorking(!working)}>Toggle working</button>
          <button type="button" className="btn btn-xs" onClick={() => setExtra([...extra, `Another message ${extra.length + 1}`])}>Add a message</button>
          <button type="button" className="btn btn-xs" onClick={() => { setAnswer(undefined); setDecided(undefined) }}>Reset</button>
        </div>
      </Section>

      <div className="flex flex-col gap-6">
        <Section title="PromptInput">
          <PromptInput value="" onChange={noop} onSubmit={noop} placeholder="Describe the Flow you want…" controls={<ModelSelect value={model} onChange={setModel} />} />
          <PromptInput value="Make the review a human approval" onChange={noop} onSubmit={noop} onStop={noop} working />
          <PromptInput value={"x".repeat(90)} onChange={noop} onSubmit={noop} maxLength={100} />
          <PromptInput value="" onChange={noop} onSubmit={noop} disabled placeholder="Disabled" />
        </Section>
        <Section title="Steps">
          <Steps steps={running} />
          <Steps steps={failed} />
          <Steps steps={done} />
        </Section>
        <Section title="Reasoning">
          <Reasoning text={plan} streaming={streaming} />
          <button type="button" className="btn btn-xs self-start" onClick={() => setStreaming(!streaming)}>{streaming ? "End the stream" : "Start streaming"}</button>
        </Section>
        <Section title="Loader">
          <Loader />
          <Loader label="Checking the Flow…" />
          <TextShimmer className="text-sm">Shimmering text</TextShimmer>
        </Section>
        <Section title="Question">
          <Question question={{ id: "q2", text: "Which project should new tickets come from?", choices: ["PROJ", "OPS"] }} onAnswer={noop} />
          <Question question={{ id: "q3", text: "What should the Flow do when the tests fail?" }} onAnswer={noop} />
          <Question question={{ id: "q4", text: "Which model should the agent use?", choices: ["Sonnet", "Opus"] }} answer="Sonnet" onAnswer={noop} />
        </Section>
        <Section title="PromptSuggestion">
          <PromptSuggestion text="Fix a bug and open a pull request" highlight="pull request" onPick={noop} />
          <PromptSuggestions suggestions={REFINEMENTS} onPick={noop} disabled />
        </Section>
        <Section title="FlowResult">
          <FlowResult flow={flow} issues={[]} summary="No issues left." onAccept={noop} onDiscard={noop} />
          <FlowResult flow={flow} issues={issues} summary="" onAccept={noop} onDiscard={noop} decided="discarded" />
          <FlowResult flow={flow} issues={[]} summary="" onAccept={noop} onDiscard={noop} decided="accepted" />
        </Section>
        <Section title="ErrorNote">
          <ErrorNote message="Claude took too long to answer." onRetry={noop} />
          <ErrorNote message="The Flow could not be read." />
        </Section>
        <Section title="FeedbackBar">
          <FeedbackBar onHelpful={noop} onNotHelpful={noop} />
        </Section>
      </div>
    </div>
  )
}
