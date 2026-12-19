// Every FL0_* names the folder, database or adapter secrets of the fl0 running the Node (ADR 0015); the Run's id and the browser path are no folder's.
const OWN = /^FL0_(?!RUN_ID$|CHROMIUM$)/

// The environment a script or agent Node gets, so an fl0 started in its worktree can't open the folder's database or use its tokens.
export function nodeEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(base).filter(([name]) => !OWN.test(name)))
}

// Wraps the SDK's query itself, innermost, since the wrappers above it add process.env and the SDK hands it all on when given none.
export const nodeQuery = <P extends { options?: { env?: Record<string, string | undefined> } }, R>(query: (params: P) => R) => (params: P): R =>
  query({ ...params, options: { ...params.options, env: nodeEnv(params.options?.env ?? process.env) } })
