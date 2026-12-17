import { defineConfig, mergeConfig } from "vitest/config"
import shared from "../../vitest.shared.ts"
import vite from "./vite.config.ts"

export default defineConfig(env => mergeConfig(vite(env), shared))
