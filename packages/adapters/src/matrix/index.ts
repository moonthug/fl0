import { siMatrix } from "simple-icons"
import { defineAdapter } from "../adapter.ts"
import { MatrixClient, resolveMatrixConfig } from "./client.ts"
import { matrixChannels } from "./channels.ts"
import { matrixOps } from "./ops.ts"
import { syncHubs } from "./sync.ts"
import { matrixTriggers } from "./triggers.ts"

export { MatrixClient, MatrixError, resolveMatrixConfig, type MatrixConfig } from "./client.ts"

export interface MatrixOptions {
  // Inject a client in tests; otherwise one is made from FL0_MATRIX_HOMESERVER and FL0_MATRIX_TOKEN.
  client?: () => Promise<MatrixClient>
  pollIntervalSec?: number
  // How often open questions are checked for answers; defaults to pollIntervalSec.
  channelIntervalSec?: number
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
  const onError = options.onError ?? ((source, error) => console.error(`matrix ${source}: ${(error as Error).message ?? error}`))
  const defaultIntervalSec = options.pollIntervalSec ?? 10
  // Triggers and channels polling at the same interval share one sync, however many runs are waiting.
  const hub = syncHubs(connect)
  return defineAdapter({
    id: "matrix",
    icon: { viewBox: "0 0 24 24", body: `<path d="${siMatrix.path}"/>` },
    connect: async () => void (await connect()),
    ops: matrixOps(connect),
    triggers: matrixTriggers(connect, { defaultIntervalSec, onError, hub }),
    channels: matrixChannels(connect, hub(options.channelIntervalSec ?? defaultIntervalSec), error => onError("channel", error)),
  })
}

export const matrix = createMatrix()
