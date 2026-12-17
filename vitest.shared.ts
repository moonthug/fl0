import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    // Tests' git must not read the person's own config (signing, hooks, default branch), so each temp repo sets only what its test needs.
    env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    // Tests start git, shells and whole runs, which outlast vitest's 5s and 10s defaults on a busy machine.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
})
