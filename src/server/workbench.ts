import type { Hono } from 'hono'
import { defaultConfig, type WorkbenchConfig } from '../core/config'
import type { AccountRef, UsageRange, UsageResult } from '../core/types'
import { openDb, type Db } from '../store/db'
import { Repository } from '../store/repository'
import { AccountStore } from '../accounts/store'
import { AccountService } from '../accounts/service'
import { AuthStore } from '../auth/store'
import { AuthService } from '../auth/service'
import { ConsoleApiClient } from '../console/client'
import { aggregateUsageRows, emptyUsageResult, parseUsageCsv } from '../console/usage'
import { AdapterRegistry, createDefaultAdapters } from '../adapters/registry'
import { EventBus } from './sse'
import { AlertEngine } from '../alerts/engine'
import { NotificationChannelStore } from '../notifications/store'
import { NotificationService } from '../notifications/service'
import { Poller } from '../scheduler/poller'
import { createApp } from './app'

export interface WorkbenchOptions {
  config?: Partial<WorkbenchConfig>
}

export interface WorkbenchCore {
  config: WorkbenchConfig
  db: Db
  repo: Repository
  accounts: AccountService
  consoleClient: ConsoleApiClient
  registry: AdapterRegistry
  events: EventBus
  engine: AlertEngine
  notifications: NotificationService
  poller: Poller
  auth: AuthService
  aggregateUsage(range: UsageRange): Promise<UsageResult>
}

export interface Workbench extends WorkbenchCore {
  app: Hono
  close(): Promise<void>
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createWorkbench(options: WorkbenchOptions = {}): Workbench {
  const config = defaultConfig(options.config)
  const db = openDb(config.dbPath)
  const repo = new Repository(db, { pollIntervalMs: config.pollIntervalMs })
  repo.ensureDefaults()
  const consoleClient = new ConsoleApiClient({
    consoleBaseUrl: config.consoleBaseUrl,
    goBaseUrl: config.goBaseUrl,
    timeoutMs: config.requestTimeoutMs,
    userAgent: config.httpUserAgent,
  })
  const store = new AccountStore(config.accountsPath)
  const accounts = new AccountService({ repo, store, client: consoleClient })
  const registry = new AdapterRegistry(createDefaultAdapters(consoleClient))
  const events = new EventBus()
  const engine = new AlertEngine(repo)
  const notificationStore = new NotificationChannelStore(config.channelsPath)
  const notifications = new NotificationService({
    repo,
    store: notificationStore,
    events,
    userAgent: config.httpUserAgent,
  })
  const poller = new Poller({ config, repo, accounts, registry, events, engine, notifications })
  const auth = new AuthService({ store: new AuthStore(config.authPath) })

  const aggregateUsage = async (range: UsageRange): Promise<UsageResult> => {
    const now = Date.now()
    let accountsList: AccountRef[]
    try {
      accountsList = await accounts.syncAll()
    } catch (error) {
      return { ...emptyUsageResult(range, now), available: false, error: errorMessage(error) }
    }
    if (accountsList.length === 0) return emptyUsageResult(range, now)
    const metas = repo.listAccountMeta()
    const groups = new Map<string, string>()
    for (const account of accountsList) {
      const meta = metas.get(account.credentialId)
      if (!meta?.workspaceId) continue
      if (groups.has(meta.workspaceId)) continue
      const apiKey = accounts.getApiKey(account.credentialId)
      if (apiKey) groups.set(meta.workspaceId, apiKey)
    }
    if (groups.size === 0) {
      return { ...emptyUsageResult(range, now), available: false, error: '没有可用的账号 API key' }
    }
    const rows = []
    const errors: string[] = []
    let successes = 0
    for (const apiKey of groups.values()) {
      try {
        const csv = await consoleClient.exportUsage(apiKey, range)
        rows.push(...parseUsageCsv(csv))
        successes += 1
      } catch (error) {
        errors.push(errorMessage(error))
      }
    }
    if (successes === 0) {
      return { ...emptyUsageResult(range, now), available: false, error: errors.join('; ') || '用量导出失败' }
    }
    const result = aggregateUsageRows(rows, range, now)
    if (errors.length > 0) result.error = `部分账号用量不可用：${errors.join('; ')}`
    return result
  }

  const core: WorkbenchCore = {
    config,
    db,
    repo,
    accounts,
    consoleClient,
    registry,
    events,
    engine,
    notifications,
    poller,
    auth,
    aggregateUsage,
  }
  const app = createApp(core)
  return {
    ...core,
    app,
    close: async () => {
      poller.stop()
      try {
        await notifications.flush()
      } catch {
        // ignore notification flush errors on close
      }
      try {
        db.close()
      } catch {
        // ignore
      }
    },
  }
}
