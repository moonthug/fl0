import { useEffect, useState } from "react"
import { api } from "./api.ts"
import { folderOf, tabTitle, type Folder } from "./folder.ts"

// The folder this canvas's server works on, read once since a server never changes folder; it also titles the browser tab.
export function useFolder(): Folder | undefined {
  const [folder, setFolder] = useState<Folder>()

  useEffect(() => {
    let stopped = false
    api.health()
      .then(h => {
        if (!stopped && h.dir) setFolder(folderOf(h.dir, h.home))
      })
      // Without it the header just shows no folder; the pages already say when the server is away.
      .catch(() => {})

    return () => {
      stopped = true
    }
  }, [])

  useEffect(() => {
    document.title = tabTitle(folder)
  }, [folder])

  return folder
}
