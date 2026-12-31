import { readFile } from "node:fs/promises"
import { join } from "node:path"

// Whether a process is still alive; ESRCH means it is gone.
export const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// A shell whose two sleeping children, as turbo's and vitest's, would hold the pipes open; their PIDs go in pids.
export const TREE = ["sh", "-c", "sleep 60 & echo $! >> pids; sleep 60 & echo $! >> pids; echo $$ >> pids; wait"]

export async function pidsIn(dir: string): Promise<number[]> {
  for (;;) {
    const pids = (await readFile(join(dir, "pids"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(Number)
    if (pids.length >= 3) return pids
    await new Promise(r => setTimeout(r, 20))
  }
}
