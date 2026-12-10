import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, loadEnv } from "vite"

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, "FL0_")
  const server = `http://localhost:${env.FL0_PORT ?? 4317}`

  // Extra hosts the dev server answers, such as a tunnel's, comma-separated; set in apps/web/.env.local so they stay out of git.
  const allowedHosts = (env.FL0_ALLOWED_HOSTS ?? "").split(",").map(h => h.trim()).filter(Boolean)

  return {
    plugins: [react(), tailwindcss()],
    server: {
      allowedHosts,
      proxy: {
        "/api": server,
        "/ws": { target: server, ws: true },
      },
    },
  }
})
