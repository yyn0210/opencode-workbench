import { serve } from '@hono/node-server'
import type { ServerType } from '@hono/node-server'
import type { WorkbenchConfig } from '../core/config'
import { createWorkbench, type Workbench } from './workbench'

export interface RunningServer {
  workbench: Workbench
  server: ServerType
  port: number
  url: string
  close(): Promise<void>
}

export async function startWorkbenchServer(config: WorkbenchConfig): Promise<RunningServer> {
  const workbench = createWorkbench({ config })
  try {
    await workbench.accounts.syncAll()
  } catch {
    // store errors are reported per request; start the server anyway
  }
  let resolveInfo: (port: number) => void = () => undefined
  const infoPromise = new Promise<number>((resolve) => {
    resolveInfo = resolve
  })
  let server: ServerType
  try {
    server = serve(
      {
        fetch: workbench.app.fetch,
        hostname: config.host,
        port: config.port,
      },
      (info) => {
        resolveInfo(info.port)
      },
    )
  } catch (error) {
    await workbench.close()
    throw error
  }
  workbench.poller.start()
  const port = await infoPromise
  return {
    workbench,
    server,
    port,
    url: `http://${config.host}:${port}`,
    close: async () => {
      workbench.poller.stop()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
      await workbench.close()
    },
  }
}
