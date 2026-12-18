import { useCallback, useEffect, useReducer, useRef, useState } from "react"
import type { ClaudeModel, Flow } from "@fl0/graph"
import { savedModel } from "../components/SuggestButton.tsx"
import { api } from "./api.ts"
import { flowSuggestReducer, initialSuggestState, openQuestion, turnsFor, type FlowSuggestState, type SuggestQuestion } from "./flowSuggest.ts"

// The same key the per-field ✨ reads, so both start on the model last used for either.
const MODEL_KEY = "fl0.suggest.model"

export type FlowSuggest = {
  state: FlowSuggestState
  question?: SuggestQuestion
  model: ClaudeModel
  setModel(model: ClaudeModel): void
  send(text: string): void
  answer(questionId: string, text: string): void
  refine(text: string): void
  stop(): void
  // Forgets the proposal (accepted or discarded) but keeps the conversation.
  clearProposal(): void
  reset(): void
}

// The conversation that builds a Flow. `changing` is the Flow to change, or undefined to make a new one; a proposal, once there, is what is changed.
export function useFlowSuggest(changing?: Flow): FlowSuggest {
  const [state, dispatch] = useReducer(flowSuggestReducer, initialSuggestState)
  const [model, setModel] = useState<ClaudeModel>(savedModel)
  const pending = useRef<AbortController>(undefined)
  // Read when sending, so a send made right after a change sees it without waiting for a render.
  const latest = useRef({ state, changing, model })
  latest.current = { state, changing, model }

  const send = useCallback((text: string) => {
    const { state, changing, model } = latest.current
    if (!text.trim() || state.working) return
    const controller = new AbortController()
    pending.current = controller
    localStorage.setItem(MODEL_KEY, model)
    const flow = state.proposal?.flow ?? changing
    const request = { turns: turnsFor(state, text), model, ...(flow && { flow }) }
    dispatch({ type: "send", text })

    void (async () => {
      try {
        for await (const event of api.suggestFlow(request, controller.signal)) {
          if (controller.signal.aborted) return
          dispatch({ type: "event", event })
        }
        // A stream cut off before done or error ends the exchange too; after either, this changes nothing.
        if (!controller.signal.aborted) dispatch({ type: "failed", message: "the answer stopped short" })
      } catch (err) {
        if (controller.signal.aborted) return
        dispatch({ type: "failed", message: `the server couldn't be reached: ${(err as Error).message}` })
      }
    })()
  }, [])

  const stop = useCallback(() => {
    pending.current?.abort()
    dispatch({ type: "stopped" })
  }, [])

  const reset = useCallback(() => {
    pending.current?.abort()
    dispatch({ type: "reset" })
  }, [])

  // A conversation still streaming when the panel closes is dropped.
  useEffect(() => () => pending.current?.abort(), [])

  return {
    state,
    question: openQuestion(state),
    model,
    setModel,
    send,
    answer: (_questionId, text) => send(text),
    refine: send,
    stop,
    clearProposal: useCallback(() => dispatch({ type: "clearProposal" }), []),
    reset,
  }
}
