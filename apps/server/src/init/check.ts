import { createGithub, createItsaplan, createRocketChat, type Adapter, type CheckResult } from "@fl0/adapters"
import type { CheckInput } from "./run.ts"

// Each adapter as adapters.ts builds it for fl0 up: settings from the FL0_* variables the loader resolved, nothing else.
const builders: Record<string, (input: CheckInput) => Adapter> = {
  github: ({ folder, env }) => createGithub({ cwd: folder, env }),
  itsaplan: ({ env }) => createItsaplan({ env }),
  rocketchat: ({ env }) => createRocketChat({ env }),
}

// The adapter's own check; undefined for one fl0 doesn't know or one without a check.
export async function checkAdapter(id: string, input: CheckInput): Promise<CheckResult | undefined> {
  return builders[id]?.(input).check?.()
}
