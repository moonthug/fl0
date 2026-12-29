import { useCallback, useEffect, useRef, useState, type RefObject } from "react"

// Long enough to get from a line or Node to its off-screen name, which stays while pointed at.
export const LINGER_MS = 350
const THINGS = ".react-flow__edge, .react-flow__node"

export type Hovered = { kind: "edge" | "node"; id: string }

// The Edge or Node under the pointer on the canvas `ref` is in; anything marked data-keeps-hover counts as still being on it.
export function useHovered(ref: RefObject<HTMLElement | null>): [Hovered | undefined, () => void] {
  const [hovered, setHovered] = useState<Hovered>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const clear = useCallback(() => {
    clearTimeout(timer.current)
    setHovered(undefined)
  }, [])

  useEffect(() => {
    const canvas = ref.current?.closest(".react-flow")
    if (!canvas) return

    const leave = () => {
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setHovered(undefined), LINGER_MS)
    }
    const over = (e: Event) => {
      const target = e.target as Element
      if (target.closest("[data-keeps-hover]")) return clearTimeout(timer.current)

      const thing = target.closest(THINGS)
      const id = thing?.getAttribute("data-id")
      if (!thing || !id) return leave()

      clearTimeout(timer.current)
      const kind = thing.matches(".react-flow__edge") ? "edge" : "node"
      setHovered(was => (was?.kind === kind && was.id === id ? was : { kind, id }))
    }
    canvas.addEventListener("pointerover", over)
    canvas.addEventListener("pointerleave", leave)

    return () => {
      clearTimeout(timer.current)
      canvas.removeEventListener("pointerover", over)
      canvas.removeEventListener("pointerleave", leave)
    }
  }, [ref])

  return [hovered, clear]
}
