import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./App.tsx"
import { Showcase } from "./components/chat/Showcase.tsx"
import "./app.css"

// In development #/kit shows every chat component in every state, to check them by eye.
const kit = import.meta.env.DEV && location.hash === "#/kit"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {kit ? <Showcase /> : <App />}
  </StrictMode>,
)
