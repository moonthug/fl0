// SIGHUP too: a closing terminal or `hc kill` sends it, and a process dying on it leaves its runs running in fl0.db.
export const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const

// Resolves on the first stop signal; later ones are ignored while the process stops its runs.
export function stopSignal(): Promise<NodeJS.Signals> {
  return new Promise(resolve => {
    const on = (signal: NodeJS.Signals) => {
      for (const s of STOP_SIGNALS) process.removeListener(s, on)
      for (const s of STOP_SIGNALS) process.on(s, () => {})
      resolve(signal)
    }
    for (const s of STOP_SIGNALS) process.on(s, on)
  })
}
