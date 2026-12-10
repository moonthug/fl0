import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    // The server tests start git, pnpm and a browser, and miss their timeouts when their files compete for the machine.
    fileParallelism: false,
    hookTimeout: 60_000,
  },
})
