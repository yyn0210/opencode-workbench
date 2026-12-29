import type { WorkbenchConfig } from '../core/config'
import { QuotaFetchError } from '../core/errors'
import type { AccountRef, AdapterCredential, QuotaAdapter, QuotaSnapshot } from '../core/types'
import type { AccountService } from '../accounts/service'
import type { Repository } from '../store/repository'
import type { EventBus } from '../server/sse'
import type { AlertEngine } from '../alerts/engine'
import type { AdapterRegistry } from '../adapters/registry'
import type { NotificationService } from '../notifications/service'

export interface PollerDeps {
  config: WorkbenchConfig
  repo: Repository
  accounts: AccountService
  registry: AdapterRegistry
  events: EventBus
  engine: AlertEngine
  notifications: NotificationService
}

export interface PollerStatus {
  running: boolean
  intervalMs: number
  lastPollAt: number | null
  nextPollAt: number | null
}

const BACKOFF_MS = [60_000, 300_000, 900_000]

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class Poller {
  private timer: NodeJS.Timeout | null = null
  private stopped = true
  private polling: Promise<void> | null = null
  private lastPollAt: number | null = null
  private lastCleanupAt = 0
  private nextDue = new Map<string, number>()
  private failures = new Map<string, number>()

  constructor(private readonly deps: PollerDeps) {}

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.lastCleanupAt = 0
    this.schedule(0)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private intervalMs(): number {
    try {
      const settings = this.deps.repo.getSettings()
      return Math.max(50, Number(settings.pollIntervalMs) || this.deps.config.pollIntervalMs)
    } catch {
      return Math.max(50, this.deps.config.pollIntervalMs)
    }
  }

  getStatus(): PollerStatus {
    let nextPollAt: number | null = null
    if (!this.stopped && this.nextDue.size > 0) {
      nextPollAt = Math.min(...this.nextDue.values())
    }
    return { running: !this.stopped, intervalMs: this.intervalMs(), lastPollAt: this.lastPollAt, nextPollAt }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.tick()
    }, Math.max(0, delayMs))
    this.timer.unref?.()
  }

  private async tick(): Promise<void> {
    if (this.stopped) return
    try {
      await this.pollOnce(false)
    } finally {
      this.scheduleAfterPoll()
    }
  }

  private scheduleAfterPoll(): void {
    if (this.stopped) return
    const now = Date.now()
    const base = this.intervalMs()
    const due = this.nextDue.size > 0 ? Math.min(...this.nextDue.values()) : now + base
    this.schedule(Math.max(0, due - now))
  }

  /** Manual refresh: ignore backoff/due times and run a full poll now. */
  async refreshNow(): Promise<void> {
    this.failures.clear()
    this.nextDue.clear()
    await this.runSerialized(true)
    if (!this.stopped) this.scheduleAfterPoll()
  }

  private runSerialized(ignoreDue: boolean): Promise<void> {
    const run = () => this.pollOnce(ignoreDue)
    let p: Promise<void>
    if (!this.polling) {
      p = run().finally(() => {
        if (this.polling === p) this.polling = null
      })
    } else {
      const prev = this.polling.catch(() => undefined)
      p = prev.then(run).finally(() => {
        if (this.polling === p) this.polling = null
      })
    }
    this.polling = p
    return p
  }

  notifySettingsChanged(): void {
    if (this.stopped) return
    const now = Date.now()
    const base = this.intervalMs()
    for (const [key, due] of this.nextDue) {
      this.nextDue.set(key, Math.min(due, now + base))
    }
    this.scheduleAfterPoll()
  }

  private async pollOnce(ignoreDue: boolean): Promise<void> {
    const now = Date.now()
    if (this.lastCleanupAt === 0 || now - this.lastCleanupAt > 3600_000) {
      try {
        this.deps.repo.cleanup(now)
      } catch {
        // cleanup failure must not block polling
      }
      this.lastCleanupAt = now
    }

    let accounts: AccountRef[]
    try {
      accounts = await this.deps.accounts.syncAll()
    } catch {
      accounts = this.deps.repo.listAccounts()
    }

    const targets: { account: AccountRef; adapter: QuotaAdapter; credential: AdapterCredential | null }[] = []
    for (const account of accounts) {
      const credential = this.deps.accounts.getCredential(account.credentialId)
      const adapter = this.deps.registry.find(account, credential)
      if (adapter) targets.push({ account, adapter, credential })
    }
    if (targets.length === 0) {
      this.lastPollAt = Date.now()
      this.nextDue.clear()
      return
    }

    const base = this.intervalMs()
    const outcomes = new Map<string, { success: boolean; errors: string[] }>()
    const currentTime = Date.now()

    for (const target of targets) {
      const due = this.nextDue.get(target.account.credentialId) ?? 0
      if (!ignoreDue && currentTime < due) continue

      let snapshot: QuotaSnapshot
      let ok = false
      const fetchedAt = Date.now()
      try {
        if (!target.credential) {
          throw new QuotaFetchError('config', '凭证内容不可用（可能已过期或已删除）')
        }
        snapshot = await target.adapter.fetch(target.account, {
          now: fetchedAt,
          credential: target.credential,
          userAgent: this.deps.config.httpUserAgent,
        })
        ok = true
      } catch (error) {
        snapshot = {
          credentialId: target.account.credentialId,
          integrationId: target.account.integrationId,
          fetchedAt,
          source: 'official',
          status: 'unknown',
          meters: [],
          budgets: [],
          error: errorMessage(error),
        }
      }

      let debugRaw = false
      try {
        debugRaw = this.deps.repo.getSettings().debugRawSnapshots
        this.deps.repo.insertSnapshot(snapshot, { debugRaw })
      } catch {
        // storage failure: still emit event? keep polling other accounts
      }
      this.deps.events.emit('quota.updated', {
        credentialId: snapshot.credentialId,
        integrationId: snapshot.integrationId,
        status: snapshot.status,
        fetchedAt: snapshot.fetchedAt,
        error: snapshot.error,
      })

      const adapterOutcome = outcomes.get(target.adapter.id) ?? { success: false, errors: [] }
      if (ok) {
        this.failures.delete(target.account.credentialId)
        this.nextDue.set(target.account.credentialId, Date.now() + base)
        try {
          const alerts = this.deps.engine.evaluate(snapshot, Date.now())
          for (const alert of alerts) {
            this.deps.events.emit('alert.triggered', {
              eventId: alert.id,
              credentialId: alert.credentialId,
              meterKey: alert.meterKey,
              severity: alert.severity ?? 'warning',
              threshold: alert.threshold ?? 0,
              value: alert.value,
            })
          }
          if (alerts.length > 0) this.deps.notifications.notifyAlerts(alerts)
        } catch {
          // alert failure must not affect polling
        }
        adapterOutcome.success = true
      } else {
        const failCount = (this.failures.get(target.account.credentialId) ?? 0) + 1
        this.failures.set(target.account.credentialId, failCount)
        const backoff = BACKOFF_MS[Math.min(failCount - 1, BACKOFF_MS.length - 1)]
        this.nextDue.set(target.account.credentialId, Date.now() + Math.max(backoff, base))
        adapterOutcome.errors.push(`${target.account.label}: ${snapshot.error ?? '未知错误'}`)
      }
      outcomes.set(target.adapter.id, adapterOutcome)
    }

    for (const [adapterId, outcome] of outcomes) {
      const at = Date.now()
      if (outcome.errors.length > 0) {
        this.deps.repo.recordPollFailure(adapterId, outcome.errors.join('; '), at)
      } else if (outcome.success) {
        this.deps.repo.recordPollSuccess(adapterId, at)
      }
      const state = this.deps.repo.listPollStates().find((s) => s.adapterId === adapterId)
      if (state) this.deps.events.emit('adapter.health', state as unknown as Record<string, unknown>)
    }
    this.lastPollAt = Date.now()
  }
}
