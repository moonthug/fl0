import { defineConfig } from "vitest/config"

// Blank, the adapters read as not set up, so a test run by fl0 watch's agents, which inherit its credentials, can't reach the real services.
export const withoutCredentials = (env: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.keys(env).filter(name => /^FL0_(ROCKETCHAT|ITSAPLAN|GITHUB)_/.test(name)).map(name => [name, ""]))

export default defineConfig({
  test: {
    // Set though blank, the App's two variables also keep out the one in this machine's ~/.fl0/machine.yaml.
    // Tests' git must not read the person's own config (signing, hooks, default branch), so each temp repo sets only what its test needs.
    env: { ...withoutCredentials(process.env), FL0_GITHUB_APP_ID: "", FL0_GITHUB_APP_KEY: "", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    // Tests start git, shells and whole runs, which outlast vitest's 5s and 10s defaults on a busy machine.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
})
