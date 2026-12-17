// Shows how the SDK's maxBudgetUsd stops a session (FL0-89): `node packages/engine/src/probe-budget-cap.ts [capUsd]`. Spends real money, a few cents.
import { query } from "@anthropic-ai/claude-agent-sdk"

const cap = Number(process.argv[2] ?? 0.02)
const prompt = "Run these Bash commands one at a time, each in its own tool call, and wait for each result before the next: `echo 1`, `echo 2`, `echo 3`, `echo 4`, `echo 5`, `echo 6`, `echo 7`, `echo 8`. Then say done."
let turns = 0

// The iterator throws after an error result, which here is the expected end.
try {
  for await (const message of query({ prompt, options: { maxBudgetUsd: cap, maxTurns: 20, allowedTools: ["Bash"], permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true, settingSources: [] } })) {
    if (message.type === "assistant") console.log(`turn ${++turns}`)
    if (message.type === "result") console.log(JSON.stringify({ cap, subtype: message.subtype, total_cost_usd: message.total_cost_usd, num_turns: message.num_turns, over: +(message.total_cost_usd - cap).toFixed(4) }))
  }
} catch (err) {
  console.log(`then threw: ${(err as Error).message}`)
}
