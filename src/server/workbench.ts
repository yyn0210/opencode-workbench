import type { Hono } from 'hono'
import { defaultConfig, type WorkbenchConfig } from '../core/config'
import { openDb, type Db } from '../store/db'
import { Repository } from '../store/repository'
import { OpenCodeBridge, type BridgeOptions } from '../opencode/bridge'
import { AdapterRegistry, createDefaultAdapters } from '../adapters/registry'
import { EventBus } from './sse'
import { AlertEngine } from '../alerts/engine'
import { Poller } from '../scheduler/poller'
import { createApp } from './app'
import { aggregateLocalUsage } from '../opencode/local-usage'
import type { LocalUsageResult } from '../core/types'

export interface WorkbenchOptions {
  config?: Partial<WorkbenchConfig>
  bridgeOptions?: BridgeOptions
}

export interface WorkbenchCore {
  config: WorkbenchConfig
  db: Db
  repo: Repository
  bridge: OpenCodeBridge
  registry: AdapterRegistry
  events: EventBus
  engine: AlertEngine
  poller: Poller
  aggregateLocalUsage(range: LocalUsageResult['range']): LocalUsageResult
}

export interface Workbench extends WorkbenchCore {
  app: Hono
  close(): Promise<void>
}

export function createWorkbench(options: WorkbenchOptions = {}): Workbench {
  const config = defaultConfig(options.config)
  const db = openDb(config.dbPath)
  const repo = new Repository(db, { pollIntervalMs: config.pollIntervalMs })
  repo.ensureDefaults()
  const bridge = new OpenCodeBridge(config, options.bridgeOptions)
  const registry = new AdapterRegistry(createDefaultAdapters(config))
  const events = new EventBus()
  const engine = new AlertEngine(repo)
  const poller = new Poller({ config, repo, bridge, registry, events, engine })
  const core: WorkbenchCore = {
    config,
    db,
    repo,
    bridge,
    registry,
    events,
    engine,
    poller,
    aggregateLocalUsage: (range) => aggregateLocalUsage(config.opencodeDbPath, range, Date.now()),
  }
  const app = createApp(core)
  return {
    ...core,
    app,
    close: async () => {
      poller.stop()
      try {
        db.close()
      } catch {
        // ignore
      }
    },
  }
}
