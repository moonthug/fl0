import type { NodeLogEntry } from "../executor.ts"
import type { AgentRunner, RunnerRequest, RunnerResult } from "./runner.ts"

// What one call of the fake does: the entries it logs, then how it ends, with a chance to act in the worktree first.
export type FakeStep = { log?: NodeLogEntry[]; act?: (req: RunnerRequest) => void | Promise<void>; result: RunnerResult }

// A provider for tests: plays back one step per call, the last one again once they run out, and records each request.
export class FakeRunner implements AgentRunner {
  readonly requests: RunnerRequest[] = []

  constructor(private readonly steps: FakeStep[]) {}

  async *start(req: RunnerRequest): AsyncGenerator<NodeLogEntry, RunnerResult> {
    this.requests.push(req)
    const step = this.steps[Math.min(this.requests.length, this.steps.length) - 1]!
    yield* step.log ?? []
    await step.act?.(req)

    return step.result
  }
}

export const fakeFinished = (output: unknown, costUsd = 0.25, sessionId = "fake-session"): RunnerResult => ({ kind: "finished", output, costUsd, sessionId })
