import { siMatrix } from "simple-icons"
import { defineAdapter } from "../adapter.ts"
import { MatrixClient, resolveMatrixConfig } from "./client.ts"
import { matrixOps } from "./ops.ts"
import { matrixTriggers } from "./triggers.ts"

export { MatrixClient, MatrixError, resolveMatrixConfig, type MatrixConfig } from "./client.ts"

export interface MatrixOptions {
  // Inject a client in tests; otherwise one is made from FL0_MATRIX_HOMESERVER and FL0_MATRIX_TOKEN.
  client?: () => Promise<MatrixClient>
  pollIntervalSec?: number
  onError?: (trigger: string, error: unknown) => void
}

// Posts to and watches unencrypted Matrix rooms through the client-server API.
export function createMatrix(options: MatrixOptions = {}) {
  let client: Promise<MatrixClient> | undefined
  const connect = () => {
    client ??= (options.client ?? (async () => new MatrixClient(resolveMatrixConfig())))().then(async c => {
      await c.whoami()
      return c
    })
    // A failed connect is retried on next use instead of poisoning the adapter.
    client.catch(() => (client = undefined))
    return client
  }
  return defineAdapter({
    id: "matrix",
    icon: { viewBox: "0 0 24 24", body: `<path d="${siMatrix.path}"/>` },
    connect: async () => void (await connect()),
    ops: matrixOps(connect),
    triggers: matrixTriggers(connect, {
      defaultIntervalSec: options.pollIntervalSec ?? 10,
      onError: options.onError ?? ((trigger, error) => console.error(`matrix ${trigger}: ${(error as Error).message ?? error}`)),
    }),
  })
}

export const matrix = createMatrix()
