import { defineConfig, mergeConfig } from "vitest/config"
import shared from "../../vitest.shared.ts"

export default mergeConfig(shared, defineConfig({
  test: {
    // The server tests start git, pnpm and a browser, and miss their timeouts when their files compete for the machine.
    fileParallelism: false,
  },
}))
