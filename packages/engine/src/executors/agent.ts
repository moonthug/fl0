import { DEFAULT_PROVIDER, renderTemplate, templateOf } from "@fl0/graph"
import type { Executor, NodeResult, NodeSkill, RunContext } from "../executor.ts"
import { ProtectedFiles } from "../guard-files.ts"
import { ChatGptRunner, type ChatGptRunnerOptions } from "../providers/chatgpt.ts"
import { ClaudeRunner, type QueryFn } from "../providers/claude.ts"
import { drain, notConfigured, type RunnerResult, type Runners } from "../providers/runner.ts"
import type { SkillLibrary } from "../skills.ts"

type AgentNode = Parameters<Executor<"agent">["run"]>[0]

export type { QueryFn }

export interface AgentExecutorOptions {
  library: SkillLibrary
  // The Claude Agent SDK's query, for the default Claude provider.
  query?: QueryFn
  chatgpt?: ChatGptRunnerOptions
  // Providers in place of the defaults, as tests pass a fake.
  runners?: Runners
}

// One agent node, on the LLM it names: the provider runs the agent, and everything around it is shared.
export class AgentExecutor implements Executor<"agent"> {
  private readonly runners: Runners

  constructor(private readonly options: AgentExecutorOptions) {
    this.runners = options.runners ?? {
      claude: new ClaudeRunner({ query: options.query, libraryDir: options.library.dir }),
      chatgpt: new ChatGptRunner(options.chatgpt),
    }
  }

  async run(node: AgentNode, ctx: RunContext, signal: AbortSignal): Promise<NodeResult> {
    const { skills, missing } = this.options.library.resolve(node.skills, ctx.workspace)
    if (missing.length) return { kind: "failed", reason: `unknown skills: ${missing.join(", ")}`, cause: "agent" }

    const recorded: NodeSkill[] = skills.map(({ name, source, hash }) => ({ name, source, hash }))
    const provider = node.provider ?? DEFAULT_PROVIDER
    const runner = this.runners[provider]
    if (!runner) return { ...notConfigured(`provider ${provider} isn't available in this fl0`), skills: recorded }

    const resume = ctx.resumeSession ?? (node.session === "resume" ? ctx.session : undefined)

    // Whatever a provider's own checks miss, no agent node leaves a protected file changed in a folder the run owns.
    const protectedFiles = ProtectedFiles.take(ctx.workspace, ctx.shared ? [] : ctx.policy.protect)
    let result: RunnerResult
    try {
      result = await drain(runner.start({
        prompt: renderTemplate(templateOf(node, "prompt"), ctx.data),
        model: this.model(node, ctx),
        tools: node.tools,
        skills,
        cwd: ctx.workspace,
        shared: ctx.shared,
        output: node.output,
        // The provider caps one call; the run's total is fl0's to enforce, so a node never gets more than the run has left.
        budgetUsd: Math.min(node.budgetUsd, ctx.remainingUsd),
        maxTurns: node.maxTurns,
        resume,
        resumedUsd: resume ? ctx.sessionTotalUsd?.(resume) : undefined,
        policy: ctx.policy,
        signal,
      }), ctx.log)
    } catch (err) {
      // A provider that throws, as on a lost connection, may have changed a protected file first.
      protectedFiles.restore()
      throw err
    }

    const changed = protectedFiles.restore()
    if (changed.length) return { ...protectedChanged(changed, result), skills: recorded }

    return { ...this.explained(result, node, ctx), skills: recorded }
  }

  // A templated model can pick itself from an earlier node's output; one that renders empty falls back to the default model.
  private model(node: AgentNode, ctx: RunContext): string | undefined {
    const template = templateOf(node, "model")

    return (template && renderTemplate(template, ctx.data).trim()) || undefined
  }

  // Spending the run's budget rather than the node's reads differently, whichever provider ran out.
  private explained(result: RunnerResult, node: AgentNode, ctx: RunContext): RunnerResult {
    if (result.kind !== "failed" || result.cause !== "agent:error_max_budget_usd" || ctx.remainingUsd >= node.budgetUsd) return result
    const left = `$${ctx.remainingUsd.toFixed(2)}`

    return { ...result, reason: `agent stopped: the run budget of $${ctx.policy.budgetUsd} ran out (${left} was left when it started)` }
  }
}

// The agent's other work may rest on the change fl0 just undid, so the node fails rather than passing on its output.
function protectedChanged(changed: string[], result: RunnerResult): RunnerResult {
  return {
    kind: "failed",
    reason: `the agent changed protected files, which fl0 put back: ${changed.join(", ")}`,
    cause: "agent:protected",
    costUsd: result.costUsd,
    sessionId: result.sessionId,
    ...(result.sessionUsd !== undefined && { sessionUsd: result.sessionUsd }),
    ...(result.tokens && { tokens: result.tokens }),
  }
}
