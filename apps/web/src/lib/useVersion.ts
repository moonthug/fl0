import { useEffect, useState } from "react"
import { api, type VersionInfo } from "./api.ts"

const HOUR = 60 * 60 * 1000

// The fl0 this canvas's server runs, and any newer one; asked again each hour, as a canvas stays open for days.
export function useVersion(): VersionInfo | undefined {
  const [info, setInfo] = useState<VersionInfo>()

  useEffect(() => {
    let stopped = false
    const read = () => api.release()
      .then(v => {
        if (!stopped) setInfo(v)
      })
      // An older server has no such route; the header then shows no version.
      .catch(() => {})
    void read()
    const timer = setInterval(read, HOUR)

    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [])

  return info
}
